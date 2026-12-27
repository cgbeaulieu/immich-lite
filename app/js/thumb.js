/* Second chance for thumbnails the TV can't show (issue 3). immich's small thumbnails are
   WebP by default, and an admin can pick JPEG XL; an old engine may read neither. When one
   fails, its large preview (JPEG by default) is fetched instead, one at a time, and drawn
   into a canvas the size of the tile. Keeping the previews themselves would take several
   MB of memory per tile. */
var Thumb = (function () {
  'use strict';

  var TIMEOUT = 20000; // give up on one preview after this long
  var jobs = [], busy = false, timer = null;

  /* For an <img>'s onerror. rank() (optional) says which to load first: lowest wins. */
  function failed(img, rank) {
    var url = img.src, job;
    if (url === Grid.BLANK) { return; }
    release(img);
    img.src = Grid.BLANK;
    if (!/[?&]size=thumbnail(&|$)/.test(url)) { return; } // a face: there's no other size
    job = { img: img, url: url.replace('size=thumbnail', 'size=preview'), rank: rank };
    img.thumbJob = job;
    jobs.push(job);
    pump();
  }

  /* The image went off screen: forget its job and free its canvas. */
  function release(img) {
    var c = img.thumbCanvas;
    if (img.thumbJob) { img.thumbJob.img = null; img.thumbJob = null; }
    if (c) {
      if (c.parentNode) { c.parentNode.removeChild(c); }
      c.width = c.height = 0;
      img.thumbCanvas = null;
    }
  }

  function wait() { clearTimeout(timer); timer = setTimeout(pump, 1000); }

  /* Starts the next preview, unless one is already loading. */
  function pump() {
    var live = [], best = -1, bestRank = 0, i, r;
    if (busy) { return; }
    for (i = 0; i < jobs.length; i++) {
      if (jobs[i].img && document.body.contains(jobs[i].img)) { live.push(jobs[i]); }
    }
    jobs = live;
    if (!jobs.length) { return; }
    if (!U.$('viewer').classList.contains('hidden')) { return wait(); } // leave the TV to the viewer
    for (i = 0; i < jobs.length; i++) {
      if (!jobs[i].img.offsetWidth) { continue; } // on a hidden page
      r = jobs[i].rank ? jobs[i].rank() : 0;
      if (best < 0 || r < bestRank) { best = i; bestRank = r; }
    }
    if (best < 0) { return wait(); }
    load(jobs.splice(best, 1)[0]);
  }

  function load(job) {
    var pre = new Image(), limit;
    busy = true;
    function done(ok) {
      clearTimeout(limit);
      pre.onload = pre.onerror = null;
      if (job.img) { // not released meanwhile
        if (ok) { try { draw(job.img, pre); } catch (e) { /* out of memory: stays blank */ } }
        job.img.thumbJob = null;
      }
      pre.src = Grid.BLANK; // frees the large picture, or stops the download
      busy = false;
      setTimeout(pump, 50); // let key presses in between
    }
    limit = setTimeout(function () { done(false); }, TIMEOUT);
    pre.onload = function () { done(true); };
    pre.onerror = function () { done(false); };
    pre.src = job.url;
  }

  /* Fills the image's box, cropping what doesn't fit (object-fit: cover, by hand). Whole
     pixels only: old WebKit draws nothing if rounding puts the crop a hair outside the photo. */
  function draw(img, pre) {
    var W = img.offsetWidth, H = img.offsetHeight, w = pre.naturalWidth, h = pre.naturalHeight, c, s, sw, sh;
    if (!W || !H || !w || !h || !img.parentNode) { return; }
    c = document.createElement('canvas');
    c.className = 'thumb-canvas';
    c.width = W;
    c.height = H;
    s = Math.min(w / W, h / H);
    sw = Math.max(1, Math.min(w, Math.floor(W * s)));
    sh = Math.max(1, Math.min(h, Math.floor(H * s)));
    c.getContext('2d').drawImage(pre, Math.floor((w - sw) / 2), Math.floor((h - sh) / 2), sw, sh, 0, 0, W, H);
    img.parentNode.insertBefore(c, img.nextSibling);
    img.thumbCanvas = c;
  }

  return { failed: failed, release: release };
})();
