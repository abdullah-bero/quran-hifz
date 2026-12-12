/* مصحف الحفظ — Service Worker: التطبيق يشتغل أوفلاين */
const V = "qh-shell-v3";
const AUDIO = "qh-audio-v1";
const TAFSIR = "qh-tafsir-v1";
const CORE = ["./", "./index.html"];

/* بنبلّغ كل الصفحات المفتوحة إن فيه نسخة جديدة في الكاش */
async function notifyShell() {
  try {
    const cs = await self.clients.matchAll({ type: "window" });
    cs.forEach(c => c.postMessage({ type: "qh-shell-updated" }));
  } catch (_) {}
}

self.addEventListener("install", e => {
  e.waitUntil((async () => {
    const c = await caches.open(V);
    await c.addAll(CORE);
    try {
      const hit = await c.match("./index.html");
      if (hit && !hit.headers.get("x-cached-at")) {
        const blob = await hit.blob();
        await c.put("./index.html", new Response(blob, { headers: { "content-type": "text/html; charset=utf-8", "x-cached-at": String(Date.now()) } }));
      }
    } catch (_) {}
    await self.skipWaiting();
  })());
});

self.addEventListener("activate", e => {
  e.waitUntil((async () => {
    const ks = await caches.keys();
    await Promise.all(ks.filter(k => k !== V && k !== AUDIO && k !== TAFSIR).map(k => caches.delete(k)));
    await self.clients.claim();
  })());
});

const isAudio = url =>
  /\.(mp3|ogg|m4a|wav)$/i.test(url.pathname) ||
  /(^|\.)(everyayah\.com|mp3quran\.net|way2quran\.com)$/i.test(url.hostname);

/* نحتفظ بحد أقصى من الملفات الصوتية عشان ما ناكلش مساحة الجهاز */
async function trimAudio(cache, keep) {
  const keys = await cache.keys();
  if (keys.length <= keep) return;
  for (const k of keys.slice(0, keys.length - keep)) await cache.delete(k);
}


/* لو الطلب Range نرجّع 206 مقطوعة من الكاش، مش الملف كله بـ200 */
async function withRange(req, cached) {
  const range = req.headers.get("range");
  if (!range) return cached;
  let buf;
  try { buf = await cached.arrayBuffer(); }
  catch (_) { return cached; }          /* رد opaque: مش ممكن نقراه */
  const size = buf.byteLength;
  const m = /bytes=(\d*)-(\d*)/.exec(range);
  if (!m) return cached;
  let start, end;
  if (m[1] === "") { start = Math.max(0, size - parseInt(m[2], 10)); end = size - 1; }
  else { start = parseInt(m[1], 10); end = m[2] ? parseInt(m[2], 10) : size - 1; }
  if (start >= size) return new Response(null, { status: 416, headers: { "content-range": `bytes */${size}` } });
  end = Math.min(end, size - 1);
  const slice = buf.slice(start, end + 1);
  return new Response(slice, {
    status: 206,
    statusText: "Partial Content",
    headers: {
      "content-type": cached.headers.get("content-type") || "audio/mpeg",
      "content-range": `bytes ${start}-${end}/${size}`,
      "content-length": String(slice.byteLength),
      "accept-ranges": "bytes",
      "cache-control": "public, max-age=31536000"
    }
  });
}

self.addEventListener("fetch", e => {
  const req = e.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);

  /* التطبيق نفسه: من الكاش الأول، وبعدين الشبكة */
  if (url.origin === location.origin && (req.mode === "navigate" || /\.(html|js|json|css)$/i.test(url.pathname) || url.pathname.endsWith("/"))) {
    /* صفحة التطبيق: بتفتح فورًا من الكاش، والتحديث بيحصل في الخلفية.
       لو الملف اللي على السيرفر اتغيّر، بنبلّغ الصفحة فتجدّد نفسها لوحدها. */
    if (req.mode === "navigate") {
      e.respondWith((async () => {
        const cache = await caches.open(V);
        const cached = await cache.match("./index.html");
        /* الكاش بيتكتب ومعه وقت تخزينه، عشان مايفضلش يقدّم نسخة قديمة أكتر من ١٠ دقايق */
        const stamp = cached ? +(cached.headers.get("x-cached-at") || 0) : 0;
        const stillFresh = cached && stamp && (Date.now() - stamp < 10 * 60 * 1000);
        const save = async r => {
          try {
            const blob = await r.clone().blob();
            await cache.put("./index.html", new Response(blob, {
              headers: { "content-type": "text/html; charset=utf-8", "x-cached-at": String(Date.now()) }
            }));
          } catch (_) {}
        };
        const netP = fetch(req.url, { cache: "no-store", credentials: "same-origin" }).then(async r => {
          if (r && r.ok) {
            try {
              const fresh = await r.clone().text();
              const old = cached ? await cached.clone().text() : "";
              if (!old || old !== fresh) {
                await save(r);                                /* نكتب بس لو اتغيّر */
                if (old) notifyShell();
              }
            } catch (_) {}
          }
          return r;
        }).catch(() => null);
        if (stillFresh) { netP; return cached; }              /* فتح فوري من الكاش */
        const r = await netP;                                  /* الكاش قديم: الشبكة الأول */
        if (r && r.ok) { await save(r); return r; }
        return cached || r || new Response("أوفلاين", { status: 503, headers: { "content-type": "text/plain; charset=utf-8" } });
      })());
      return;
    }
    e.respondWith((async () => {
      const hit = await caches.match(req, { ignoreSearch: true });
      if (hit) {
        fetch(req).then(r => { if (r && r.ok) caches.open(V).then(c => c.put(req, r.clone())); }).catch(() => {});
        return hit;
      }
      try {
        const r = await fetch(req);
        if (r && r.ok) { const c = await caches.open(V); c.put(req, r.clone()); }
        return r;
      } catch (_) {
        return (await caches.match("./index.html")) || new Response("أوفلاين", { status: 503, headers: { "content-type": "text/plain; charset=utf-8" } });
      }
    })());
    return;
  }

  /* التفسير من الـAPI: كاش أول عشان يشتغل أوفلاين بعد أول عرض */
  if (url.hostname === "api.alquran.cloud") {
    e.respondWith((async () => {
      const cache = await caches.open(TAFSIR);
      const hit = await cache.match(req.url, { ignoreSearch: true });
      if (hit) return hit;
      try {
        const r = await fetch(req);
        if (r && r.ok) { try { await cache.put(req.url, r.clone()); } catch (_) {} }
        return r;
      } catch (_) {
        return new Response(JSON.stringify({ code: 0, status: "offline" }), { status: 503, headers: { "content-type": "application/json" } });
      }
    })());
    return;
  }

  /* الصوت: كاش أول (اللي اتسمع/اتنزّل مرة يشتغل أوفلاين) + دعم Range بـ206 */
  if (isAudio(url)) {
    e.respondWith((async () => {
      const cache = await caches.open(AUDIO);
      const hit = await cache.match(req.url, { ignoreSearch: true });
      if (hit) return await withRange(req, hit);
      try {
        /* بنجيب بـcors عشان نقدر نقرأ البايتات ونقسّمها لـ206 أوفلاين (كل السيرفرات بتدعم CORS) */
        let r;
        try { r = await fetch(req.url, { mode: "cors", credentials: "omit" }); }
        catch (_) { r = await fetch(req); }
        if (r && (r.ok || r.type === "opaque")) {
          try { await cache.put(req.url, r.clone()); } catch (_) {}
          try { await trimAudio(cache, 400); } catch (_) {}
        }
        if (r && r.ok) return await withRange(req, r.clone());
        return r;
      } catch (_) {
        return new Response("", { status: 504, statusText: "offline-audio" });
      }
    })());
  }
});
