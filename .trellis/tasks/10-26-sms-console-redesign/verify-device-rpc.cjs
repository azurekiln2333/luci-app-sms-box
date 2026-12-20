const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const source = fs.readFileSync(path.join(__dirname, 'device-rpc.js.txt'), 'utf8');
const rpc = new Function('baseclass', 'request', 'L', '_', source)(
  {extend: value => value}, {}, {env: {}, url: route => '/' + route}, value => value
);
const messages = [];
rpc.call = message => messages.push(message);
const update = rpc.declare({object: 'luci.sms', method: 'update', params: {id: '', read: true, starred: true}, expect: {'': {}}, reject: true});
update({id: 'test-id', read: true});
update({id: 'test-id', starred: false});
assert.deepEqual(messages[0].params[3], {id: 'test-id', read: true});
assert.deepEqual(messages[1].params[3], {id: 'test-id', starred: false});
console.log('Actual router rpc.js: read/starred wire payloads omit unchanged fields (2 assertions passed).');
