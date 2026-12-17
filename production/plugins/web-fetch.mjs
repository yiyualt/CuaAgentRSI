import { lookup } from "node:dns";
import https from "node:https";
import { BlockList, isIP } from "node:net";
import { check } from "./workspace.mjs";

// Apply the same URL and socket checks to the initial request and each hop.
export function webUrl(raw) {
  check(typeof raw === "string" && raw.length <= 2048 && !/[\s\\\p{C}]/u.test(raw));
  const url = new URL(raw);
  check(url.protocol === "https:" && !url.username && !url.password && !url.port && !url.hash);
  check(/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(url.hostname) && !isIP(url.hostname));
  check(!/\.(?:localhost|local|internal|home|lan|arpa)$/.test(url.hostname) && url.href.length <= 2048);
  return url;
}

const restricted = new BlockList();
for (const cidr of [
  "0.0.0.0/8",
  "10.0.0.0/8",
  "100.64.0.0/10",
  "127.0.0.0/8",
  "169.254.0.0/16",
  "172.16.0.0/12",
  "192.0.0.0/24",
  "192.0.2.0/24",
  "192.88.99.0/24",
  "192.168.0.0/16",
  "198.51.100.0/24",
  "203.0.113.0/24",
  "224.0.0.0/3",
]) {
  const [address, prefix] = cidr.split("/");
  restricted.addSubnet(address, Number(prefix));
}

export function permitted(address, fakeIP = false) {
  // Some local DNS proxies return synthetic addresses in 198.18.0.0/15.
  return isIP(address) === 4 && !restricted.check(address) && (fakeIP || !/^198\.1[89]\./.test(address));
}

// Validate the actual socket lookup, avoiding a second DNS resolution between
// a check and the connection. TLS still verifies the approved host name.
function publicLookup(host, options, callback) {
  lookup(host, { family: 4 }, (error, address) => {
    if (error || !permitted(address, process.env.CUA_FAKE_IP === "1"))
      return callback(Error("目标域名无法解析到允许的地址。"));
    callback(null, address, 4);
  });
}

const redirects = new Set([301, 302, 303, 307, 308]);
const maxRedirects = 5;

function request(target, signal) {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    https
      .get(
        target,
        {
          agent: false,
          family: 4,
          lookup: publicLookup,
          signal,
          headers: { "User-Agent": "CuaAgentRSI", "Accept-Encoding": "identity" },
        },
        resolve,
      )
      .on("error", reject);
  });
}

function destination(location, base) {
  try {
    check(location && location.trim() && !/[\\\p{C}]/u.test(location));
    const target = new URL(location, base);
    target.hash = "";
    return webUrl(target.href);
  } catch {
    throw Error("网页跳转缺少有效目标，或目标不在允许的 HTTPS 范围内。");
  }
}

export async function fetchPage({ url }, signal) {
  let target = webUrl(url);
  const timeout = AbortSignal.timeout(15000);
  const budget = signal ? AbortSignal.any([signal, timeout]) : timeout;
  const visited = new Set();
  while (true) {
    if (visited.has(target.href)) throw Error("网页出现循环跳转。");
    if (visited.size > maxRedirects) throw Error("网页重定向超过 5 次。");
    visited.add(target.href);
    const response = await request(target, budget);
    if (!redirects.has(response.statusCode)) return readPage(response, target);
    // Never forward a redirect body, credentials, cookies or a referrer.
    response.destroy();
    target = destination(response.headers.location, target);
  }
}

async function readPage(response, target) {
  try {
    const statusCode = response.statusCode;
    const type = response.headers["content-type"]?.split(";")[0].trim().toLowerCase();
    if (statusCode >= 300 && statusCode < 400) throw Error("网页返回不支持的响应状态 " + statusCode);
    if (!type || !/^(text\/|application\/(?:json|xml|xhtml\+xml)$)/.test(type))
      throw Error("仅支持文本、HTML、JSON 和 XML 网页。");
    const limit = 256 * 1024;
    const chunks = [];
    let size = 0;
    for await (const chunk of response) {
      chunks.push(chunk);
      size += chunk.length;
      if (size > limit) break;
    }
    const content = Buffer.concat(chunks, Math.min(size, limit)).toString("utf8");
    const kind = type === "text/html" || type === "application/xhtml+xml" ? "html" : "text";
    return { url: target.href, statusCode, body: { kind, content }, truncated: size > limit };
  } finally {
    response.destroy();
  }
}
