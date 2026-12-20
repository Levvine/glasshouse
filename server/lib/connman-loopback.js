'use strict';
// This firmware accepts a numeric IPv4 probe without an HTTP exchange.
// Keep the alternate file private to connman.service and volatile across boots.
var fs = require('fs');
var config = '/etc/connman/main.conf';
var dir = '/run/systemd/system/connman.service.d';
var drop = dir + '/90-glasshouse.conf';
var copy = '/run/glasshouse-connman.conf';
var directive = '[Service]\nBindReadOnlyPaths=' + copy + ':' + config + '\n';
var stock = 'Ipv4StatusUrl=http://lgtvonline.lge.com/';
var local = 'Ipv4StatusUrl=http://127.0.0.1:18762/';
var flag = __dirname + '/../connman-loopback.enabled';
function read(file) {
  return fs.readFileSync(file, 'utf8');
}
function replacement() {
  var text = read(config);
  var urls = text.match(/^\s*Ipv4StatusUrl\s*=.*$/gm);
  if (!urls || urls.length !== 1 || urls[0].trim() !== stock ||
      !/^TakeDnsIpResolutionAsOnline=true$/m.test(text) ||
      fs.existsSync('/var/lib/connman/custom-main.conf'))
    throw Error('Unexpected ConnMan configuration');
  return text.replace(stock, local);
}
function installed() {
  if (!fs.existsSync(drop)) return false;
  if (read(drop) !== directive) throw Error('Unknown ConnMan override');
  return true;
}
exports.supported = function () {
  try {
    if (process.getuid() !== 0) return false;
    fs.accessSync('/bin/systemctl', fs.constants.X_OK);
    fs.accessSync('/run/systemd/system', fs.constants.W_OK);
    replacement();
    installed();
    return true;
  } catch (_) { return false; }
};
function write(path, text) {
  fs.writeFileSync(path + '.tmp', text, { mode: 420 });
  fs.renameSync(path + '.tmp', path);
}
function change(on) {
  if (on) {
    var body = replacement();
    fs.mkdirSync(dir, { recursive: true });
    write(copy, body);
    write(drop, directive);
  } else if (installed()) fs.unlinkSync(drop);
}
// LG's startup script cycles eth0. Arm an independent restore before
// suppressing banners so even a Glasshouse crash cannot strand the mute.
function quietBoot(run) {
  var send = '/usr/bin/luna-send';
  var uri = 'luna://com.webos.notification/';
  return run('/usr/bin/systemd-run', [
    '--on-active=8s', '--timer-property=AccuracySec=100ms',
    send, '-n', '1', uri + 'enable', '{}'
  ], { timeout: 2000 }).then(function () {
    return run(send, ['-n', '1', uri + 'disable', '{}'], { timeout: 1500 });
  }).catch(function () {
    // Continue normal boot with banners when the timer is unavailable.
  });
}
function restart(quiet) {
  var run = require('util').promisify(require('child_process').execFile);
  return run('/bin/systemctl', ['daemon-reload'], { timeout: 15000 }).then(function () {
    if (quiet) return quietBoot(run);
  }).then(function () {
    return run('/bin/systemctl', ['restart', 'connman.service'], { timeout: 90000 });
  });
}
exports.create = function (probe) {
  var busy = false;
  var timer;
  function save(on) {
    if (on) write(flag, '1\n');
    else fs.rmSync(flag, { force: true });
  }
  function apply(on, fromDashboard) {
    if (busy) return Promise.reject(Error('ConnMan restart in progress'));
    var before = installed();
    if (on === before) {
      if (fs.existsSync(flag) !== on) save(on);
      return Promise.resolve();
    }
    busy = true;
    clearTimeout(timer);
    var delay = fromDashboard ? new Promise(function (resolve) {
      setTimeout(resolve, 3000);
    }) : Promise.resolve();
    return delay.then(function () {
      change(on);
      return restart(on && !fromDashboard);
    }).then(function () {
      save(on);
      if (on) timer = setTimeout(probe, 20000);
      else { try { fs.rmSync(copy, { force: true }); } catch (_) {} }
    }).catch(function (err) {
      if (installed() === before) throw err;
      change(before);
      return restart(false).then(function () { throw err; });
    }).finally(function () { busy = false; });
  }
  return {
    enabled: function () { return fs.existsSync(flag); },
    active: installed,
    busy: function () { return busy; },
    apply: apply
  };
};
