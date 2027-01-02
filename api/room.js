// Vercel serverless function: stores one live game per room code in Upstash Redis.
const URL_ = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
const TOKEN = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
const CLOSE_AFTER_END = 10 * 60 * 1000; // room closes 10 minutes after the game ends

async function redis(cmd) {
  const r = await fetch(URL_, {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + TOKEN, 'Content-Type': 'application/json' },
    body: JSON.stringify(cmd),
  });
  const j = await r.json();
  if (j.error) throw new Error(j.error);
  return j.result;
}
const clean = (c) => String(c || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8);

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  if (!URL_ || !TOKEN) return res.status(500).json({ error: 'Storage is not connected' });
  try {
    if (req.method === 'GET') {
      const code = clean(req.query.code);
      if (!code) return res.status(400).json({ error: 'Missing code' });
      const raw = await redis(['GET', 'gb:' + code]);
      if (!raw) return res.status(404).json({ error: 'Room not found' });
      const o = JSON.parse(raw);
      return res.status(200).json({ state: o.state, t: o.t, endedAt: o.endedAt || 0 }); // host key is never sent
    }
    if (req.method === 'POST') {
      const b = typeof req.body === 'string' ? JSON.parse(req.body) : req.body || {};
      const code = clean(b.code);
      const key = String(b.key || '');
      if (!code || key.length < 16) return res.status(400).json({ error: 'Bad request' });
      const raw = await redis(['GET', 'gb:' + code]);
      const prev = raw ? JSON.parse(raw) : null;
      if (prev && prev.key !== key) return res.status(403).json({ error: 'Not the host' });
      if (b.stop) { await redis(['DEL', 'gb:' + code]); return res.status(200).json({ ok: true }); }
      const now = Date.now();
      let endedAt = 0, ttl = 86400;
      if (b.done) { // game over: keep the original end time and close 10 minutes after it
        endedAt = (prev && prev.endedAt) || now;
        ttl = Math.ceil((endedAt + CLOSE_AFTER_END - now) / 1000);
        if (ttl < 1) { await redis(['DEL', 'gb:' + code]); return res.status(200).json({ ok: true, closed: true }); }
      }
      const body = JSON.stringify({ key, state: b.state, t: now, endedAt });
      if (body.length > 200000) return res.status(413).json({ error: 'Too large' });
      await redis(['SET', 'gb:' + code, body, 'EX', ttl]);
      return res.status(200).json({ ok: true });
    }
    return res.status(405).json({ error: 'Method not allowed' });
  } catch (e) {
    return res.status(500).json({ error: 'Server error' });
  }
};
