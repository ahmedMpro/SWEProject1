// Express 4 only catches errors thrown synchronously by a handler. Since the database is async, handlers are written as
// `async (req, res) => { ... }`; this makes a rejected promise reach the error handler too (what Express 5 does natively).
// Imported once, before any route is defined, by app.js. Error handlers (4 arguments) are left untouched.
import Layer from 'express/lib/router/layer.js';

const original = Layer.prototype.handle_request;
if (!original.asyncAware) {
  Layer.prototype.handle_request = function handleRequest(req, res, next) {
    const fn = this.handle;
    if (fn.length > 3) return original.call(this, req, res, next);
    try {
      const out = fn(req, res, next);
      if (out && typeof out.then === 'function') out.then(undefined, next);
    } catch (e) {
      next(e);
    }
    return undefined;
  };
  Layer.prototype.handle_request.asyncAware = true;
}
