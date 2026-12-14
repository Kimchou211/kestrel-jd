// Used only by the Cloudflare build (see "alias" in wrangler.jsonc).
// The real body-parser does not load on Workers; this covers the JSON parsing the app needs.
function json() {
  return (req, res, next) => {
    if (!String(req.headers['content-type'] || '').includes('application/json')) return next();
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size <= 4 * 1024 * 1024) chunks.push(chunk);
    });
    req.on('end', () => {
      if (size > 4 * 1024 * 1024) return res.status(413).json({ error: 'Request body is too large.' });
      try {
        req.body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
      } catch {
        return res.status(400).json({ error: 'Invalid JSON body.' });
      }
      next();
    });
  };
}
const unused = () => (req, res, next) => next();
module.exports = { json, raw: unused, text: unused, urlencoded: unused };
