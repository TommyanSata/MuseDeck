const Module = require('module');
const path = require('path');

const REPO_ROOT = path.resolve(__dirname, '../..');
const pkg = require(path.join(REPO_ROOT, 'package.json'));

let activeUserDataDir = '';
let hooked = false;

function installElectronMock(userDataDir) {
  activeUserDataDir = userDataDir;
  if (hooked) return REPO_ROOT;
  hooked = true;
  const origLoad = Module._load;
  Module._load = function (request, parent, isMain) {
    if (request === 'electron') {
      return {
        app: {
          getAppPath: () => REPO_ROOT,
          getVersion: () => pkg.version || '1.3.0',
          getPath: () => activeUserDataDir,
          isPackaged: false
        },
        session: {
          fromPartition: () => ({
            fetch: async () => ({
              ok: false,
              status: 404,
              headers: new Map(),
              arrayBuffer: async () => new ArrayBuffer(0)
            })
          })
        },
        BrowserWindow: class {}
      };
    }
    return origLoad.apply(this, arguments);
  };
  return REPO_ROOT;
}

module.exports = { installElectronMock, REPO_ROOT };
