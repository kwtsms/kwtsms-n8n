// Send SMS must filter numbers by the country list in the /coverage/ answer.
const test = require('node:test');
const assert = require('node:assert');
const { getCoveragePrefixes } = require('../dist/nodes/KwtSms/GenericFunctions');
const { KwtSms } = require('../dist/nodes/KwtSms/KwtSms.node');

test('reads prefixes, falls back to coverage, else empty', () => {
	assert.deepStrictEqual(getCoveragePrefixes({ prefixes: ['965', '971'] }), ['965', '971']);
	assert.deepStrictEqual(getCoveragePrefixes({ coverage: ['965'] }), ['965']);
	assert.deepStrictEqual(getCoveragePrefixes({ result: 'OK' }), []);
});

test('error map covers ERR034 to ERR037', () => {
	const source = require('fs').readFileSync(require.resolve('../dist/nodes/KwtSms/GenericFunctions'), 'utf8');
	for (const code of ['ERR034', 'ERR035', 'ERR036', 'ERR037']) assert.ok(source.includes(code), code);
});

test('send skips numbers outside the covered prefixes', async () => {
	const sent = [];
	const params = { resource: 'sms', operation: 'send', to: '96800000000,99900000000', message: 'hi', senderId: 'KWT-SMS', testMode: true, options: {} };
	const context = {
		getInputData: () => [{ json: {} }],
		getNodeParameter: (name, _i, fallback) => (name in params ? params[name] : fallback),
		getCredentials: async () => ({ defaultSenderId: 'KWT-SMS' }),
		getWorkflowStaticData: () => ({}),
		getContext: () => ({}),
		evaluateExpression: () => 0,
		getNode: () => ({ name: 'kwtSMS' }),
		continueOnFail: () => false,
		logger: { info() {}, warn() {}, error() {}, debug() {} },
		helpers: {
			httpRequestWithAuthentication: async (_cred, options) => {
				if (options.url.endsWith('/coverage/')) return { result: 'OK', prefixes: ['968'] };
				sent.push(options.body);
				return { result: 'OK', numbers: 1, 'points-charged': 1, 'balance-after': 1, 'msg-id': 'x' };
			},
		},
	};
	const [[item]] = await new KwtSms().execute.call(context);
	assert.strictEqual(sent.length, 1);
	assert.strictEqual(sent[0].mobile, '96800000000');
	assert.strictEqual(item.json.skippedNumbers.length, 1);
});
