import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { experimental_defineHostEntry } from "@get-bb/plugin-sdk/host";
import { localPickerContract, localPickerResult } from "./local-picker-contract";

// XDG FileChooser is a system dialog, including on Wayland. Keep the D-Bus
// connection alive until Response (a one-shot gdbus invocation cannot do this).
const selectDirectory = `
import json, uuid
from gi.repository import Gio, GLib

bus = Gio.bus_get_sync(Gio.BusType.SESSION, None)
loop = GLib.MainLoop()
token = 'bb_' + uuid.uuid4().hex
sender = bus.get_unique_name()[1:].replace('.', '_')
request = '/org/freedesktop/portal/desktop/request/' + sender + '/' + token
result = [None]

def response(connection, sender_name, object_path, interface, signal, params, data):
    code, values = params.unpack()
    if code == 0 and values.get('uris'):
        path, host = GLib.filename_from_uri(values['uris'][0])
        if not host or host == 'localhost':
            result[0] = path
    loop.quit()

options = {'handle_token': GLib.Variant('s', token), 'directory': GLib.Variant('b', True), 'accept_label': GLib.Variant('s', 'Add project')}
subscription = bus.signal_subscribe('org.freedesktop.portal.Desktop', 'org.freedesktop.portal.Request', 'Response', request, None, Gio.DBusSignalFlags.NONE, response, None)
(actual,) = bus.call_sync('org.freedesktop.portal.Desktop', '/org/freedesktop/portal/desktop', 'org.freedesktop.portal.FileChooser', 'OpenFile', GLib.Variant('(ssa{sv})', ('', 'Choose a project folder', options)), GLib.VariantType.new('(o)'), Gio.DBusCallFlags.NONE, 5000, None).unpack()
if actual != request:
    raise RuntimeError('The desktop FileChooser does not support request tokens')
loop.run()
bus.signal_unsubscribe(subscription)
print(json.dumps({'path': result[0]}))
`;

export default experimental_defineHostEntry({
  contract: localPickerContract,
  handlers: {
    async pickFolder(_, { signal }) {
      if (process.platform !== "linux") throw new Error("The XDG folder picker requires a Linux desktop.");
      const { stdout } = await promisify(execFile)("python3", ["-c", selectDirectory], { signal, timeout: 110_000, maxBuffer: 16_384 });
      return localPickerResult.parse(JSON.parse(stdout));
    },
  },
});
