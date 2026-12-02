// Loaded with `--import` by the integration and E2E test scripts.
//
// Supertest starts a server for `request(app)` with `app.listen(0)`, which
// listens on every address ("::"), and then sends the request to 127.0.0.1.
// On macOS another program can already be listening on 127.0.0.1 at the port
// the system hands out. The system allows both, and a request to 127.0.0.1
// goes to the other program, so a test gets that program's reply (often a
// 404) instead of the app's. Linux doesn't allow the overlap, so CI never
// sees it, but full local runs failed about one time in five.
//
// Listening on 127.0.0.1 itself means the system never picks a port that's
// taken there. Listening on a named address finishes a moment later, so the
// request waits for it before it's sent.
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { Test } = require("supertest");

const waitingPath = Symbol("waitingPath");
const { serverAddress, end } = Test.prototype;

Test.prototype.serverAddress = function (app, path) {
  if (app.address()) return serverAddress.call(this, app, path);
  this._server = app.listen(0, "127.0.0.1");
  this[waitingPath] = path;
  return `http://127.0.0.1${path}`; // the port is added once the server is listening
};

Test.prototype.end = function (fn) {
  const path = this[waitingPath];
  if (path === undefined) return end.call(this, fn);
  delete this[waitingPath];

  const server = this._server;
  const send = () => {
    this.url = `http://127.0.0.1:${server.address().port}${path}`;
    end.call(this, fn);
  };
  if (server.listening) {
    send();
    return this;
  }
  const onListening = () => {
    server.off("error", onError);
    send();
  };
  const onError = (err) => {
    server.off("listening", onListening);
    if (fn) fn(err);
    else this.emit("error", err);
  };
  server.once("listening", onListening);
  server.once("error", onError);
  return this;
};
