// A retry of the node must never send again to a number that kwtSMS already accepted.
const test = require('node:test');
const assert = require('node:assert');
const { KwtSms } = require('../dist/nodes/KwtSms/KwtSms.node');

const OK = (body) => ({ result: 'OK', numbers: body.mobile.split(',').length, 'points-charged': 1, 'balance-after': 9, 'msg-id': 'x' });

function setup(items, answers, { continueOnFail = false } = {}) {
	const sent = [];
	const nodeContext = {};
	const state = { runIndex: 0 };
	const context = {
		getInputData: () => items.map(() => ({ json: {} })),
		getNodeParameter: (name, i, fallback) => ({ resource: 'sms', operation: 'send', senderId: 'KWT-SMS', testMode: true, ...items[i] })[name] ?? fallback,
		getCredentials: async () => ({}),
		getWorkflowStaticData: () => ({}),
		getContext: () => nodeContext,
		evaluateExpression: () => state.runIndex,
		getNode: () => ({ name: 'kwtSMS', typeVersion: 1, parameters: { to: '={{ $json.to }}', message: '={{ $json.message }}' } }),
		continueOnFail: () => continueOnFail,
		logger: { info() {}, warn() {}, error() {}, debug() {} },
		helpers: {
			httpRequestWithAuthentication: async (_cred, options) => {
				if (options.url.endsWith('/coverage/')) return { result: 'OK', prefixes: ['999'] };
				sent.push(options.body.mobile.split(','));
				const answer = answers.length ? answers.shift() : OK;
				return typeof answer === 'function' ? answer(options.body) : answer;
			},
		},
	};
	return { sent, state, run: () => new KwtSms().execute.call(context) };
}
const throws = (code) => () => { throw Object.assign(new Error('socket problem'), { code }); };
const numbers = (n) => Array.from({ length: n }, (_, i) => `999${String(10000000 + i)}`);

test('second batch refused: the retry sends only the rest', async () => {
	const all = numbers(350);
	const { sent, run } = setup([{ to: all.join(','), message: 'hi' }], [OK, { result: 'ERROR', code: 'ERR013' }]);
	await assert.rejects(run(), /ERR013.*200 of 350 numbers were already accepted/);
	const [[item]] = await run();
	assert.deepStrictEqual(sent.map((s) => s.length), [200, 150, 150]);
	assert.deepStrictEqual([...sent[0], ...sent[2]], all);
	assert.strictEqual(item.json.totalNumbersSent, 350);
	assert.strictEqual(item.json.batchesSent, 2);
});

test('second item refused: the retry does not send the first item again', async () => {
	const { sent, run } = setup([{ to: '99900000001', message: 'a' }, { to: '99900000002', message: 'b' }], [OK, { result: 'ERROR', code: 'ERR013' }]);
	await assert.rejects(run(), /ERR013/);
	const [items] = await run();
	assert.deepStrictEqual(sent.flat(), ['99900000001', '99900000002', '99900000002']);
	assert.strictEqual(items.length, 2);
});

test('a message that changes on each try: accepted numbers get no second SMS', async () => {
	const item = { to: numbers(350).join(','), message: 'at 10:01' };
	const { sent, run } = setup([item], [OK, { result: 'ERROR', code: 'ERR013' }]);
	await assert.rejects(run(), /200 of 350/);
	item.message = 'at 10:02';
	await run();
	assert.deepStrictEqual(sent.map((s) => s.length), [200, 150, 150]);
});

test('a message that changes after an unconfirmed send: the retry does not send', async () => {
	const item = { to: '99900000001', message: 'code 111' };
	const { sent, run } = setup([item], [throws('ECONNRESET')]);
	await assert.rejects(run(), /may already be sent/);
	item.message = 'code 222';
	await assert.rejects(run(), /may already be sent/);
	assert.strictEqual(sent.length, 1);
});

test('second batch unconfirmed: the retry still says how many were accepted', async () => {
	const { sent, run } = setup([{ to: numbers(350).join(','), message: 'hi' }], [OK, throws('ETIMEDOUT')]);
	await assert.rejects(run(), /may already be sent.*200 of 350/);
	await assert.rejects(run(), /may already be sent.*200 of 350/);
	assert.strictEqual(sent.length, 2);
});

test('connection error: the details carry the code and no advice to try again', async () => {
	const { run } = setup([{ to: '99900000001', message: 'a' }], [throws('ETIMEDOUT')]);
	await assert.rejects(run(), (e) => !/retry|try again/i.test(`${e.message} ${e.description}`) && /ETIMEDOUT/.test(`${e.description}`));
});

for (const [name, answer] of [
	['timeout', throws('ECONNABORTED')],
	['connection reset', throws('ECONNRESET')],
	['HTML page', '<html>502</html>'],
	['empty answer', null],
	['no result', {}],
	['other result', { result: 'QUEUED?' }],
]) {
	test(`${name}: says it may be sent, and the retry does not send`, async () => {
		const { sent, run } = setup([{ to: '99900000001', message: 'a' }], [answer]);
		await assert.rejects(run(), /may already be sent/);
		await assert.rejects(run(), /may already be sent/);
		assert.strictEqual(sent.length, 1);
	});
}

test('never connected: the retry sends', async () => {
	const { sent, run } = setup([{ to: '99900000001', message: 'a' }], [throws('ECONNREFUSED')]);
	await assert.rejects(run(), /request failed/);
	await run();
	assert.strictEqual(sent.length, 2);
});

test('error code without a result keeps its code', async () => {
	const { run } = setup([{ to: '99900000001', message: 'a' }], [{ code: 'ERR003' }]);
	await assert.rejects(run(), /ERR003/);
});

test('a loop sends the same text again on its next pass', async () => {
	const { sent, state, run } = setup([{ to: '99900000001', message: 'a' }], []);
	await run();
	state.runIndex = 1;
	await run();
	assert.strictEqual(sent.length, 2);
});

test('continue on fail: the item carries the error', async () => {
	const { run } = setup([{ to: '99900000001', message: 'a' }], [throws('ETIMEDOUT')], { continueOnFail: true });
	const [[item]] = await run();
	assert.match(item.json.error, /may already be sent/);
});
