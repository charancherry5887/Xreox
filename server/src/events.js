// Real-time updates using Server-Sent Events (works in every browser and in Electron).
// Channels: "shop:<shopId>" for the owner app, "job:<jobId>" for the customer.
const channels = new Map();

function subscribe(channel, res) {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no', // disable buffering behind nginx
  });
  res.write('retry: 3000\n\n');
  if (!channels.has(channel)) channels.set(channel, new Set());
  channels.get(channel).add(res);
  const ping = setInterval(() => res.write(': ping\n\n'), 25_000);
  res.on('close', () => {
    clearInterval(ping);
    const set = channels.get(channel);
    if (set) { set.delete(res); if (!set.size) channels.delete(channel); }
  });
}

function publish(channel, event, data) {
  const set = channels.get(channel);
  if (!set) return;
  const msg = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const res of set) res.write(msg);
}

const listeners = (channel) => (channels.get(channel) || new Set()).size;

module.exports = { subscribe, publish, listeners };
