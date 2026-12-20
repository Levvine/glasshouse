'use strict';
var assert = require('assert');
var fs = require('fs');
var vm = require('vm');
var files = {};
var config = '/etc/connman/main.conf';
var stock = 'Ipv4StatusUrl=http://lgtvonline.lge.com/\nTakeDnsIpResolutionAsOnline=true\nIpv6StatusUrl=http://lgtvonline.lge.com/\n';
var drop = '/var/systemd/system/env/connman.env';
var copy = '/var/lib/glasshouse-connman/main.conf';
files['/etc/systemd/system/connman.service'] = 'EnvironmentFile=-' + drop + '\n';
var calls = [], fail = false;
var disk = {
  constants: fs.constants,
  accessSync: function () {},
  mkdirSync: function () {},
  existsSync: function (p) { return p in files; },
  readFileSync: function (p) { return files[p]; },
  writeFileSync: function (p, text) { files[p] = text; },
  renameSync: function (a, b) { files[b] = files[a]; delete files[a]; },
  unlinkSync: function (p) { delete files[p]; },
  rmSync: function (p) { delete files[p]; }
};
var api = {};
vm.runInNewContext(fs.readFileSync(__dirname + '/../server/lib/connman-loopback.js', 'utf8'), {
  exports: api, __dirname: '/lib', process: { getuid: function () { return 0; } },
  setTimeout: function (f, ms) { if (ms === 3000) f(); }, clearTimeout: function () {},
  require: function (name) {
    if (name === 'fs') return disk;
    if (name === 'util') return require('util');
    assert.strictEqual(name, 'child_process');
    return { execFile: function (cmd, args, opts, cb) {
      assert.strictEqual(cmd, '/bin/systemctl');
      calls.push(args.join(' '));
      if (fail && args[0] === 'restart') { fail = false; return cb(Error('restart failed')); }
      cb(null);
    } };
  }
});
(async function () {
  files[config] = stock.replace('true', 'false');
  assert(!api.supported());
  files[config] = stock;
  files[drop] = 'another override';
  assert(!api.supported());
  delete files[drop];
  assert(api.supported());
  var mode = api.create(function () {});
  var applying = mode.apply(true, true);
  await assert.rejects(mode.apply(false), /in progress/);
  await applying;
  assert.strictEqual(files[config], stock);
  assert.strictEqual(files[copy], stock.replace('lgtvonline.lge.com', '127.0.0.1:18762'));
  assert.strictEqual(files[drop], 'EXTRA_PARAM="-c ' + copy + '"\n');
  assert(mode.enabled());
  await mode.apply(true);
  assert.deepStrictEqual(calls, ['restart connman.service']);
  await mode.apply(false, true);
  assert(!mode.enabled() && !mode.active() && !(copy in files));
  fail = true;
  await assert.rejects(mode.apply(true, true), /restart failed/);
  assert(!mode.enabled() && !mode.active());
  assert.strictEqual(calls.length, 4);
  await assert.rejects(mode.apply(true, false), /Select the mode/);
  console.log('ConnMan loopback tests passed');
})().catch(function (err) { console.error(err); process.exitCode = 1; });
