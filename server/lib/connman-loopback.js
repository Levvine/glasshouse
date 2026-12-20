'use strict';
// This firmware accepts a numeric IPv4 probe without an HTTP exchange.
// systemd reads LG's optional environment file on each service start.
var fs = require('fs');
var config = '/etc/connman/main.conf';
var dir = '/var/systemd/system/env';
var drop = dir + '/connman.env';
var dataDir = '/var/lib/glasshouse-connman';
var copy = dataDir + '/main.conf';
var directive = 'EXTRA_PARAM="-c ' + copy + '"\n';
var stock = 'Ipv4StatusUrl=http://lgtvonline.lge.com/';
var local = 'Ipv4StatusUrl=http://127.0.0.1:18762/';

function read(file) {
  return fs.readFileSync(file, 'utf8');
}
function replacement() {
  var text = read(config);
  var urls = text.match(/^\s*Ipv4StatusUrl\s*=.*$/gm);
  if (!urls || urls.length !== 1 || urls[0].trim() !== stock ||
      !/^TakeDnsIpResolutionAsOnline=true$/m.test(text) ||
      fs.existsSync('/var/lib/connman/debug-mode') || fs.existsSync('/var/lib/connman/custom-main.conf'))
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
    fs.accessSync('/var', fs.constants.W_OK);
    if (read('/etc/systemd/system/connman.service').indexOf('EnvironmentFile=-' + drop + '\n') === -1)
      return false;
    var expected = replacement();
    if (installed() && read(copy) !== expected) return false;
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
    fs.mkdirSync(dataDir, { recursive: true });
    if (fs.existsSync(copy) && read(copy) !== body) throw Error('Unexpected ConnMan copy');
    write(copy, body);
    write(drop, directive);
  } else if (installed()) fs.unlinkSync(drop);
}
function restart() {
  var run = require('util').promisify(require('child_process').execFile);
  return run('/bin/systemctl', ['restart', 'connman.service'], { timeout: 90000 });
}
exports.create = function (probe) {
  var busy = false;
  var timer;
  function apply(on, fromDashboard) {
    if (busy) return Promise.reject(Error('ConnMan restart in progress'));
    var before = installed();
    if (on === before) return Promise.resolve();
    // Never cycle Ethernet when Glasshouse starts.
    if (!fromDashboard) return Promise.reject(Error('Select the mode in Glasshouse'));
    busy = true;
    clearTimeout(timer);
    var delay = new Promise(function (resolve) {
      setTimeout(resolve, 3000);
    });
    return delay.then(function () {
      change(on);
      return restart();
    }).then(function () {
      if (on) timer = setTimeout(probe, 20000);
      else { try { fs.rmSync(copy, { force: true }); } catch (_) {} }
    }).catch(function (err) {
      if (installed() === before) throw err;
      change(before);
      return restart().then(function () { throw err; });
    }).finally(function () { busy = false; });
  }
  return {
    enabled: installed,
    active: installed,
    busy: function () { return busy; },
    apply: apply
  };
};
