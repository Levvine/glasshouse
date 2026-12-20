'use strict';
var assert = require('assert');
var fs = require('fs');
var vm = require('vm');
var files = {};
var config = '/etc/connman/main.conf';
var stock = 'Ipv4StatusUrl=http://lgtvonline.lge.com/\nTakeDnsIpResolutionAsOnline=true\nIpv6StatusUrl=http://lgtvonline.lge.com/\n';
var drop = '/run/systemd/system/connman.service.d/90-glasshouse.conf';
var copy = '/run/glasshouse-connman.conf';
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
  setTimeout: function () {}, clearTimeout: function () {},
  require: function (name) {
    if (name === 'fs') return disk;
    if (name === 'util') return require('util');
    assert.strictEqual(name, 'child_process');
    return { execFile: function (cmd, args, opts, cb) {
      if (cmd === '/usr/bin/systemd-run') {
        assert(args.includes('--on-active=8s'));
        assert(args.includes('luna://com.webos.notification/enable'));
        calls.push('restore timer');
        return cb(fail ? Error('timer unavailable') : null);
      }
      if (cmd === '/usr/bin/luna-send') {
        assert(args.includes('luna://com.webos.notification/disable'));
        calls.push('mute');
        return cb(null);
      }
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
  var applying = mode.apply(true);
  await assert.rejects(mode.apply(false), /in progress/);
  await applying;
  assert.strictEqual(files[config], stock);
  assert.strictEqual(files[copy], stock.replace('lgtvonline.lge.com', '127.0.0.1:18762'));
  assert(files[drop].includes('BindReadOnlyPaths='));
  assert(mode.enabled());
  await mode.apply(true);
  assert.deepStrictEqual(calls, ['daemon-reload', 'restore timer', 'mute', 'restart connman.service']);
  await mode.apply(false);
  assert(!mode.enabled() && !mode.active() && !(copy in files));
  fail = true;
  await assert.rejects(mode.apply(true), /restart failed/);
  assert(!mode.enabled() && !mode.active());
  assert.strictEqual(calls.length, 11);
  assert.strictEqual(calls.filter(function (x) { return x === 'mute'; }).length, 1);
  console.log('ConnMan loopback tests passed');
})().catch(function (err) { console.error(err); process.exitCode = 1; });
