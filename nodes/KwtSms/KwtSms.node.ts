/**
 * kwtSMS n8n Community Node
 *
 * Provides SMS operations via the kwtSMS gateway (kwtsms.com):
 *   - Send SMS (single and bulk with auto-batching)
 *   - Check account balance
 *   - List coverage (active country prefixes)
 *   - List sender IDs
 *   - Validate phone numbers
 *
 * Related files:
 *   - ./GenericFunctions.ts (API helper, phone normalization, message cleaning)
 *   - ./descriptions/ (resource and operation parameter definitions)
 *   - ../../credentials/KwtSmsApi.credentials.ts (credential definition)
 *
 * @see https://www.kwtsms.com/integrations.html
 */
import type {
	IExecuteFunctions,
	INodeExecutionData,
	INodeType,
	INodeTypeDescription,
	IDataObject,
	JsonObject,
} from 'n8n-workflow';

import { NodeApiError, NodeConnectionTypes, NodeOperationError, sleep } from 'n8n-workflow';

import {
	getCoveragePrefixes,
	UnknownSendError,
	kwtSmsApiRequest,
	normalizePhone,
	cleanMessage,
	deduplicateNumbers,
	maskPhone,
} from './GenericFunctions';
import type { SendRecord } from './GenericFunctions';

import {
	smsOperations,
	smsFields,
	accountOperations,
	accountFields,
	senderOperations,
	senderFields,
	validationOperations,
	validationFields,
} from './descriptions';

/** Maximum numbers per API request. */
const MAX_NUMBERS_PER_BATCH = 200;

/** Delay between batch requests in milliseconds. */
const BATCH_DELAY_MS = 500;

export class KwtSms implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'kwtSMS',
		name: 'kwtSms',
		// Light + dark icon variants, n8n review of 0.4.0 (icon-prefer-themed-variants).
		icon: { light: 'file:kwtsms.svg', dark: 'file:kwtsms.dark.svg' },
		group: ['output'],
		// Version 2 moves Sender ID and Test Mode into Options; existing workflows stay on 1.
		version: [1, 2],
		defaultVersion: 2,
		subtitle: '={{$parameter["operation"] + ": " + $parameter["resource"]}}',
		description: 'Send SMS, check balance, validate numbers via kwtSMS gateway',
		defaults: {
			name: 'kwtSMS',
		},
		inputs: [NodeConnectionTypes.Main],
		outputs: [NodeConnectionTypes.Main],
		usableAsTool: true,
		credentials: [
			{
				name: 'kwtSmsApi',
				required: true,
			},
		],
		properties: [
			// Resource selector
			{
				displayName: 'Resource',
				name: 'resource',
				type: 'options',
				noDataExpression: true,
				options: [
					{
						name: 'Account',
						value: 'account',
						description: 'Check balance or list coverage',
					},
					{
						name: 'Sender',
						value: 'sender',
						description: 'List approved sender IDs on the account',
					},
					{
						name: 'SMS',
						value: 'sms',
						description: 'Send single or bulk SMS messages',
					},
					{
						name: 'Validation',
						value: 'validation',
						description: 'Validate phone numbers',
					},
				],
				default: 'sms',
			},
			// Operations and fields per resource
			...smsOperations,
			...smsFields,
			...accountOperations,
			...accountFields,
			...senderOperations,
			...senderFields,
			...validationOperations,
			...validationFields,
		],
	};

	async execute(this: IExecuteFunctions): Promise<INodeExecutionData[][]> {
		const items = this.getInputData();
		const returnData: INodeExecutionData[] = [];

		for (let i = 0; i < items.length; i++) {
			try {
				const resource = this.getNodeParameter('resource', i) as string;
				const operation = this.getNodeParameter('operation', i) as string;

				// ----- SMS: Send -----
				if (resource === 'sms' && operation === 'send') {
					const rawTo = this.getNodeParameter('to', i) as string;
					const rawMessage = this.getNodeParameter('message', i) as string;
					// Version 2 reads the Options collection; an option not added keeps the old default
					// (test mode ON, sender from credentials). Version 1 reads the old top-level fields.
					let senderId: string;
					let testMode: boolean;
					if (this.getNode().typeVersion >= 2) {
						const options = this.getNodeParameter('options', i, {}) as {
							senderId?: string;
							testMode?: boolean;
						};
						senderId = options.senderId ?? '';
						testMode = options.testMode ?? true;
					} else {
						senderId = this.getNodeParameter('senderId', i) as string;
						testMode = this.getNodeParameter('testMode', i, true) as boolean;
					}

					// Fall back to default sender ID from credentials if not specified
					if (!senderId) {
						const credentials = await this.getCredentials('kwtSmsApi');
						senderId = (credentials.defaultSenderId as string) || 'KWT-SMS';
					}

					// Pre-send pipeline: split on common separators, normalize, dedupe.
					const rawParts = rawTo.split(/[,;\n\r\t]+/);
					const nonEmptyParts = rawParts.filter((p) => p.trim().length > 0);
					const normalizedNumbers = nonEmptyParts
						.map((n) => normalizePhone(n.trim()))
						.filter((n) => n.length >= 7);
					const invalidInputs = nonEmptyParts.length - normalizedNumbers.length;

					const uniqueNumbers = deduplicateNumbers(normalizedNumbers);
					const message = cleanMessage(rawMessage);

					if (uniqueNumbers.length === 0) {
						throw new NodeOperationError(
							this.getNode(),
							'No valid phone numbers provided after normalization.',
						);
					}

					if (message.length === 0) {
						throw new NodeOperationError(this.getNode(), 'Message is empty after cleaning.');
					}

					// n8n runs the whole node again on "Retry On Fail". Keep what was sent, so a retry sends only the rest.
					const context = this.getContext('node');
					const recordName = `kwtsmsSend:${this.evaluateExpression('{{ $runIndex }}', i)}:${i}`;
					// The fields as typed, not their values: a message with the time or a random code changes on each try.
					const recordKey = JSON.stringify(this.getNode().parameters);
					let record = context[recordName] as SendRecord | undefined;
					if (!record || record.key !== recordKey) {
						record = { key: recordKey, sent: [], responses: [] };
						context[recordName] = record;
					}
					const waiting = uniqueNumbers.filter((num) => !(record as SendRecord).sent.includes(num));
					if (record.result && waiting.length === 0) {
						returnData.push({ json: record.result, pairedItem: { item: i } });
						continue;
					}
					if (record.unknown) {
						throw new NodeOperationError(this.getNode(), record.unknown);
					}

					// Use cached balance as a soft check; do not call /balance/ pre-send.
					const staticData = this.getWorkflowStaticData('node');
					const rawCached = staticData.balance;
					const cachedBalance =
						typeof rawCached === 'number' && Number.isFinite(rawCached) ? rawCached : undefined;
					if (cachedBalance !== undefined && cachedBalance <= 0 && !testMode) {
						throw new NodeOperationError(
							this.getNode(),
							`Cached account balance is zero (${cachedBalance} credits). Cannot send SMS.`,
						);
					}

					// Pre-send coverage check. Only swallow ERR033 (no active coverage).
					let coveragePrefixes: string[] = [];
					try {
						const coverageResponse = await kwtSmsApiRequest.call(this, 'POST', '/coverage/');
						coveragePrefixes = getCoveragePrefixes(coverageResponse);
					} catch (err) {
						const error = err as Error & { description?: string };
						const isNoCoverage =
							error.message?.includes('ERR033') || error.description?.includes('ERR033');
						if (!isNoCoverage) {
							// n8n scanner rule require-node-api-error: wrap instead of re-throwing raw errors (n8n verification)
							throw new NodeApiError(this.getNode(), err as JsonObject);
						}
						this.logger.warn(
							'kwtSMS: No active coverage (ERR033), sending without coverage filter.',
						);
					}

					// Filter numbers by coverage (if coverage data available)
					let numbersToSend = waiting;
					const skippedNumbers: string[] = [];

					if (coveragePrefixes.length > 0) {
						numbersToSend = [];
						for (const num of waiting) {
							const hasRoute = coveragePrefixes.some((prefix) => num.startsWith(prefix));
							if (hasRoute) {
								numbersToSend.push(num);
							} else {
								skippedNumbers.push(num);
								this.logger.info(
									`kwtSMS: Skipping ${maskPhone(num)}, no route for country prefix.`,
								);
							}
						}
					}

					if (numbersToSend.length === 0 && record.responses.length === 0) {
						throw new NodeOperationError(
							this.getNode(),
							'No numbers remain after coverage check. All numbers are to unsupported countries.',
						);
					}

					// Batch sending (no ERR013 retry: a single failure surfaces to the caller).
					const batches: string[][] = [];
					for (let j = 0; j < numbersToSend.length; j += MAX_NUMBERS_PER_BATCH) {
						batches.push(numbersToSend.slice(j, j + MAX_NUMBERS_PER_BATCH));
					}

					const allResults = record.responses;
					let latestBalance: number | undefined = cachedBalance;

					for (let batchIndex = 0; batchIndex < batches.length; batchIndex++) {
						const batch = batches[batchIndex];

						// Delay between batches (not before the first one)
						if (batchIndex > 0) {
							await sleep(BATCH_DELAY_MS);
						}

						const sendBody: IDataObject = {
							sender: senderId,
							mobile: batch.join(','),
							message,
							test: testMode ? '1' : '0',
						};

						let response: IDataObject;
						try {
							response = await kwtSmsApiRequest.call(this, 'POST', '/send/', sendBody);
						} catch (err) {
							const { message: reason } = err as Error;
							if (record.sent.length === 0) {
								if (err instanceof UnknownSendError) record.unknown = reason;
								throw new NodeApiError(this.getNode(), err as JsonObject);
							}
							const total = record.sent.length + numbersToSend.length - batchIndex * MAX_NUMBERS_PER_BATCH;
							const text = `${reason} (${record.sent.length} of ${total} numbers were already accepted before this error.)`;
							if (err instanceof UnknownSendError) record.unknown = text;
							throw new NodeOperationError(this.getNode(), text);
						}
						allResults.push(response);
						record.sent.push(...batch);

						const balanceAfter = response['balance-after'];
						if (typeof balanceAfter === 'number' && Number.isFinite(balanceAfter)) {
							latestBalance = balanceAfter;
							staticData.balance = balanceAfter;
						}
					}

					// Aggregate results
					const totalSent = allResults.reduce(
						(sum, r) => sum + ((r.numbers as number) || 0),
						0,
					);
					const totalCharged = allResults.reduce(
						(sum, r) => sum + ((r['points-charged'] as number) || 0),
						0,
					);

					record.sent.push(...skippedNumbers);
					record.result = {
						result: 'OK',
						mode: testMode ? 'test' : 'live',
						totalNumbersSent: totalSent,
						totalPointsCharged: totalCharged,
						balanceAfter: latestBalance ?? null,
						batchesSent: allResults.length,
						invalidInputs,
						skippedNumbers: skippedNumbers.map(maskPhone),
						batches: allResults,
					};
					returnData.push({ json: record.result, pairedItem: { item: i } });
				}

				// ----- Account: Get Balance -----
				else if (resource === 'account' && operation === 'getBalance') {
					const response = await kwtSmsApiRequest.call(this, 'POST', '/balance/');
					const available = response.available;
					if (typeof available === 'number' && Number.isFinite(available)) {
						this.getWorkflowStaticData('node').balance = available;
					}
					returnData.push({
						json: response,
						pairedItem: { item: i },
					});
				}

				// ----- Account: Get Coverage -----
				// SMS Get Status (/status/) and Get Delivery Report (/dlr/)
				else if (resource === 'sms' && (operation === 'getStatus' || operation === 'getDeliveryReport')) {
					const msgid = (this.getNodeParameter('messageId', i) as string).trim();
					if (!/^[A-Za-z0-9]+$/.test(msgid)) {
						throw new NodeOperationError(this.getNode(), 'Message ID must be the msg-id returned by Send.', {
							itemIndex: i,
						});
					}
					const endpoint = operation === 'getStatus' ? '/status/' : '/dlr/';
					const response = await kwtSmsApiRequest.call(this, 'POST', endpoint, { msgid });
					returnData.push({
						json: response,
						pairedItem: { item: i },
					});
				}

				else if (resource === 'account' && operation === 'getCoverage') {
					const response = await kwtSmsApiRequest.call(this, 'POST', '/coverage/');
					returnData.push({
						json: response,
						pairedItem: { item: i },
					});
				}

				// ----- Sender: List -----
				else if (resource === 'sender' && operation === 'list') {
					const response = await kwtSmsApiRequest.call(this, 'POST', '/senderid/');
					returnData.push({
						json: response,
						pairedItem: { item: i },
					});
				}

				// ----- Validation: Validate Numbers -----
				else if (resource === 'validation' && operation === 'validateNumbers') {
					const rawNumbers = this.getNodeParameter('numbers', i) as string;
					const normalized = rawNumbers
						.split(/[,;\n\r\t]+/)
						.map((n) => normalizePhone(n.trim()))
						.filter((n) => n.length > 0);

					if (normalized.length === 0) {
						throw new NodeOperationError(
							this.getNode(),
							'No valid phone numbers provided after normalization.',
						);
					}

					const response = await kwtSmsApiRequest.call(this, 'POST', '/validate/', {
						mobile: normalized.join(','),
					});
					returnData.push({
						json: response,
						pairedItem: { item: i },
					});
				}
			} catch (error) {
				if (this.continueOnFail()) {
					returnData.push({
						json: {
							error: (error as Error).message,
						},
						pairedItem: { item: i },
					});
					continue;
				}
				// n8n scanner rule require-node-api-error: wrap instead of re-throwing raw errors (n8n verification)
				if (error instanceof NodeOperationError) {
					throw new NodeOperationError(this.getNode(), error, { itemIndex: i });
				}
				throw new NodeApiError(this.getNode(), error as JsonObject, { itemIndex: i });
			}
		}

		return [returnData];
	}
}

