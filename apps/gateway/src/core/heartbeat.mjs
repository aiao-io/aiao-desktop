/** Cloudflare 会断开长时间没有数据的连接；比它短得多，也能早点发现对方已经不在了。 */
const BEAT_MS = 20_000;

/**
 * 隔一会儿问一次对方还在不在，浏览器会自动回答（ADESK-US-230）。上一次还没有回音的直接断开：
 * 断网时对方来不及说，留着它会占住唯一的席位，对方回来也连不上。返回把一条连接加进来的函数。
 */
export function heartbeat(sockets, every = BEAT_MS) {
  const silent = new WeakSet();
  const timer = setInterval(() => {
    for (const socket of sockets.clients) {
      if (silent.has(socket)) {
        socket.terminate();
        continue;
      }
      silent.add(socket);
      socket.ping();
    }
  }, every).unref();
  sockets.once('close', () => clearInterval(timer));
  return socket => {
    const heard = () => silent.delete(socket);
    socket.on('pong', heard).on('message', heard);
  };
}
