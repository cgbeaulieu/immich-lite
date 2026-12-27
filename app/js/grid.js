/* Focusable thumbnail grid with titled sections and lazy image loading.

   Items are split into sections (a day in the timeline, "People" on Explore...).
   Like immich's web timeline, a section smaller than a row is packed beside its
   neighbours instead of taking a whole row. Up/down navigation therefore works on
   screen rows (tiles sharing a top edge), picking the nearest tile by position.

   No IntersectionObserver on the old engine: what's on screen is worked out from
   scrollTop and tile offsets. Far off screen, images are released and whole sections
   are taken out of the page again, to keep memory and layout work down on the TV. */
var Grid = (function () {
  'use strict';

  var BLANK = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
  var LOAD_SCREENS = 1.5; // load images this many screens above and below the view
  var KEEP_SCREENS = 3;   // release images and take sections out further away than this
  var ATTACH_SCREENS = 2; // put sections back this close (between the two above)
  var MORE_SCREENS = 1.5; // ask for more items when the end is this close
  var HYDRATE_MS = 120;   // at most one hydrate per this long: old TVs choke on per-pixel work
  var GAP = 4;            // px between photos (2px margin each side)

  function Grid(box, opts) {
    var self = this;
    this.box = box;
    this.opts = opts || {};
    this.reset(null);

    // Magic Remote wheel / pointer scrolling.
    box.addEventListener('scroll', function () { self.hydrateSoon(); }, false);
    window.addEventListener('resize', function () {
      var i;
      for (i = 0; i < self.sections.length; i++) { self.attach(self.sections[i]); }
      for (i = 0; i < self.sections.length; i++) { self.size(self.sections[i]); }
      self.layout(0);
      self.hydrateSoon();
    }, false);
  }

  /* render(item) -> {thumb, label, sub, shape: 'photo' | 'card' | 'person',
       ratio (photos: width / height, laid out in justified rows),
       corner (top-right mark such as '▶ 0:06'), heart, badge} */
  Grid.prototype.reset = function (render) {
    clearTimeout(this.timer);
    this.timer = null;
    this.lastHydrate = 0;
    this.box.innerHTML = '';
    this.box.scrollTop = 0;
    for (var k in this.loaded) { if (this.loaded.hasOwnProperty(k)) { Thumb.release(this.tiles[k].firstChild); } }
    this.render = render;
    this.items = [];
    this.tiles = [];
    this.sections = [];   // {key, el, body, start, count, top, h, out}
    this.secOf = [];      // item index -> section index
    this.ratios = [];     // item index -> width / height (photos), or 0
    this.rows = [];       // screen rows: {start, end, top}
    this.rowOf = [];      // item index -> row index
    this.geo = [];        // item index -> {top, left, w, h}
    this.loaded = {};
    this.focus = 0;
    this.active = !!this.active;
  };

  /* Adds items to the end. Items with a different key from the last section start a
     new section, titled with title (no title: just a new row). */
  Grid.prototype.append = function (items, key, title) {
    var frag = document.createDocumentFragment(), last = this.sections[this.sections.length - 1];
    var i, tile, el, body, header;
    if (!items.length) { return; }
    if (!last || (key !== undefined && key !== last.key)) {
      el = document.createElement('div');
      el.className = 'section';
      body = document.createElement('div');
      el.appendChild(body);
      if (title) {
        header = document.createElement('div');
        header.className = 'section-title';
        header.textContent = title;
        body.appendChild(header);
      }
      this.box.appendChild(el);
      last = { key: key, el: el, body: body, start: this.items.length, count: 0, top: 0, h: 0, out: false };
      this.sections.push(last);
    }
    this.attach(last); // more photos for a section that was taken out
    for (i = 0; i < items.length; i++) {
      tile = this.makeTile(items[i], this.items.length);
      frag.appendChild(tile);
      this.secOf.push(this.sections.length - 1);
      this.ratios.push(tile.ratio || 0);
      this.items.push(items[i]);
      this.tiles.push(tile);
    }
    last.count += items.length;
    last.body.appendChild(frag);
    this.size(last);
    this.layout(last.start);
    this.hydrateSoon();
  };

  Grid.prototype.innerWidth = function () {
    var bs = window.getComputedStyle(this.box);
    return this.box.clientWidth - parseFloat(bs.paddingLeft) - parseFloat(bs.paddingRight);
  };

  /* A section narrower than a full row shrinks to its tiles so the next one can sit
     beside it; anything wider takes the full width. */
  Grid.prototype.size = function (s) {
    var t = this.tiles[s.start], cs, outer, perRow;
    if (this.ratios[s.start]) { return this.justify(s); }
    cs = window.getComputedStyle(t);
    outer = t.offsetWidth + parseFloat(cs.marginLeft) + parseFloat(cs.marginRight);
    perRow = Math.max(1, Math.floor(this.innerWidth() / outer));
    s.el.style.width = s.count < perRow ? (s.count * outer + 'px') : '100%';
    U.toggleClass(s.el, 'narrow', s.count < perRow);
  };

  /* Photos keep their own shape, like immich's timeline: tiles are added to a row at
     the target height until it would overflow, then the row is scaled down to fill the
     width exactly. A short last row stays at the target height, and a section that's
     only that row keeps its natural width so the next day can sit beside it. */
  Grid.prototype.justify = function (s) {
    var W = this.innerWidth(), H = this.opts.rowHeight ? this.opts.rowHeight() : 235;
    var end = s.start + s.count, row = [], sum = 0, full = false, i, w;
    for (i = s.start; i < end; i++) {
      row.push(i);
      sum += this.ratios[i];
      if (sum * H + row.length * GAP >= W) {
        this.sizeRow(row, (W - row.length * GAP) / sum, W - row.length * GAP);
        row = [];
        sum = 0;
        full = true;
      }
    }
    w = row.length ? this.sizeRow(row, H, 0) + row.length * GAP : 0;
    s.el.style.width = full ? '100%' : w + 'px';
    U.toggleClass(s.el, 'narrow', !full);
  };

  /* Sizes one row of tiles to height h. With fill, the rounded widths add up to fill
     exactly, so floats never wrap early. Returns the tiles' total width. */
  Grid.prototype.sizeRow = function (row, h, fill) {
    var total = 0, j, w, st;
    for (j = 0; j < row.length; j++) {
      w = Math.floor(this.ratios[row[j]] * h);
      if (fill && j === row.length - 1) { w = fill - total; }
      st = this.tiles[row[j]].style;
      st.width = w + 'px';
      st.height = Math.round(h) + 'px';
      total += w;
    }
    return total;
  };

  Grid.prototype.makeTile = function (item, index) {
    var self = this, r = this.render(item);
    var tile = document.createElement('div');
    var img = document.createElement('img');
    var el, sub;
    tile.className = 'tile ' + (r.shape || 'photo') + (r.thumb ? '' : ' nothumb');
    tile.ratio = r.ratio > 0 ? Math.max(0.2, Math.min(5, r.ratio)) : 0; // tame extreme panoramas
    img.className = 'thumb';
    img.src = BLANK;
    img.setAttribute('data-src', r.thumb || '');
    // The TV can't show it: the large preview instead, nearest the middle of the screen first.
    img.onerror = function () {
      Thumb.failed(img, function () {
        var g = self.geo[index];
        return g ? Math.abs(g.top + g.h / 2 - self.box.scrollTop - self.box.clientHeight / 2) : 0;
      });
    };
    img.onload = function () { if (img.src !== BLANK) { U.addClass(img, 'in'); } }; // fade in
    tile.appendChild(img);
    this.addMarks(tile, r);
    if (r.icon) {
      el = document.createElement('div');
      el.className = 'card-icon';
      el.innerHTML = Icons.svg(r.icon);
      tile.appendChild(el);
    }
    if (r.badge) {
      el = document.createElement('span');
      el.className = 'badge';
      el.textContent = r.badge;
      tile.appendChild(el);
    }
    if (r.label) {
      el = document.createElement('div');
      el.className = 'label';
      el.textContent = r.label;
      if (r.sub) {
        sub = document.createElement('span');
        sub.className = 'sub';
        sub.textContent = r.sub;
        el.appendChild(sub);
      }
      tile.appendChild(el);
    }
    // Magic Remote pointer: hovering focuses, clicking opens. No scrolling on hover.
    tile.onmouseover = function () {
      if (self.opts.onPointer) { self.opts.onPointer(); }
      self.setFocus(index, true);
    };
    tile.onclick = function () {
      self.setFocus(index, true);
      if (self.opts.onSelect) { self.opts.onSelect(self.items[index], index); }
    };
    return tile;
  };

  /* The small marks over a photo: video length / stack count top-right, a heart
     bottom-left for favorites. */
  Grid.prototype.addMarks = function (tile, r) {
    var el;
    if (r.corner) {
      el = document.createElement('span');
      el.className = 'mark corner';
      el.textContent = r.corner;
      tile.appendChild(el);
    }
    if (r.heart) {
      el = document.createElement('span');
      el.className = 'mark heart';
      el.textContent = '♥';
      tile.appendChild(el);
    }
  };

  /* Redraws one tile's marks after its item changed (e.g. starred in the viewer). */
  Grid.prototype.refreshMarks = function (i) {
    var tile = this.tiles[i], marks, j;
    if (!tile) { return; }
    marks = tile.querySelectorAll('.mark');
    for (j = 0; j < marks.length; j++) { tile.removeChild(marks[j]); }
    this.addMarks(tile, this.render(this.items[i]));
  };

  /* Rebuilds the screen rows from item from on (the start of a section): runs of tiles
     with the same top edge. Tiles flow in order, so their tops never go back up.

     Positions are read here, once per layout (new photos, a new screen size), and kept
     in this.geo. Reading offsetTop after a focus change makes the old engine lay out the
     whole grid again, which made every key press slow on a big library.

     Photos are only ever added at the end, which moves nothing before the last section,
     so append() measures from there. The sections measured must be in the page: tiles
     taken out of it read as 0. */
  Grid.prototype.layout = function (from) {
    var i, s, el, g, row;
    for (i = from ? this.secOf[from] : 0; i < this.sections.length; i++) {
      s = this.sections[i];
      s.top = s.el.offsetTop;
      s.h = s.el.getBoundingClientRect().height; // not offsetHeight: its rounding would add up
    }
    this.geo.length = this.rowOf.length = from;
    while (this.rows.length && this.rows[this.rows.length - 1].start >= from) { this.rows.pop(); }
    row = this.rows[this.rows.length - 1];
    if (row) { row.end = Math.min(row.end, from); } // a small day can share the row before it
    for (i = from; i < this.tiles.length; i++) {
      el = this.tiles[i];
      g = { top: el.offsetTop, left: el.offsetLeft, w: el.offsetWidth, h: el.offsetHeight };
      this.geo.push(g);
      if (!row || g.top !== row.top) {
        row = { start: i, end: i + 1, top: g.top, bottom: g.top + g.h };
        this.rows.push(row);
      } else {
        row.end = i + 1;
      }
      this.rowOf.push(this.rows.length - 1);
    }
  };

  /* Takes a section's title and tiles out of the page. Its own box stays, at the size it
     had, so nothing around it moves and this.geo stays true. */
  Grid.prototype.detach = function (s) {
    if (s.out) { return; }
    s.el.style.height = s.h + 'px';
    s.el.removeChild(s.body);
    s.out = true;
  };

  Grid.prototype.attach = function (s) {
    if (!s.out) { return; }
    s.el.appendChild(s.body);
    s.el.style.height = '';
    s.out = false;
  };

  /* First row reaching below y. */
  Grid.prototype.rowAt = function (y) {
    var lo = 0, hi = this.rows.length - 1, mid;
    while (lo < hi) {
      mid = (lo + hi) >> 1;
      if (this.rows[mid].bottom < y) { lo = mid + 1; } else { hi = mid; }
    }
    return lo;
  };

  /* Runs hydrate() shortly, once for any number of calls. The last call always counts:
     skipping it would leave the photos it was for blank. */
  Grid.prototype.hydrateSoon = function () {
    var self = this;
    if (this.timer) { return; }
    this.timer = setTimeout(function () {
      self.timer = null;
      self.lastHydrate = Date.now();
      self.hydrate();
    }, Math.max(0, Math.min(HYDRATE_MS, this.lastHydrate + HYDRATE_MS - Date.now())));
  };

  /* Makes the page match the scroll position: puts sections and images near the view in,
     takes those far from it out, and asks for more items near the end. */
  Grid.prototype.hydrate = function () {
    var h = this.box.clientHeight, top = this.box.scrollTop, r, i, s, img, src, k, y, last;
    var from = top - h * LOAD_SCREENS, to = top + h * (1 + LOAD_SCREENS);
    if (!this.rows.length || !h) { return; }

    for (i = 0; i < this.sections.length; i++) {
      s = this.sections[i];
      if (s.top + s.h < top - h * KEEP_SCREENS || s.top > top + h * (1 + KEEP_SCREENS)) {
        this.detach(s);
      } else if (s.top + s.h > top - h * ATTACH_SCREENS && s.top < top + h * (1 + ATTACH_SCREENS)) {
        this.attach(s);
      }
    }

    for (r = this.rowAt(from); r < this.rows.length; r++) {
      if (this.rows[r].top > to) { break; }
      for (i = this.rows[r].start; i < this.rows[r].end; i++) {
        if (!this.loaded[i]) {
          img = this.tiles[i].firstChild;
          src = img.getAttribute('data-src');
          if (src) { img.src = src; this.loaded[i] = true; }
        }
      }
    }
    for (k in this.loaded) {
      if (this.loaded.hasOwnProperty(k)) {
        y = this.geo[k].top;
        if (y < top - h * KEEP_SCREENS || y > top + h * (1 + KEEP_SCREENS)) {
          U.removeClass(this.tiles[k].firstChild, 'in');
          this.tiles[k].firstChild.src = BLANK;
          Thumb.release(this.tiles[k].firstChild);
          delete this.loaded[k];
        }
      }
    }

    last = this.geo[this.geo.length - 1];
    if (last.top < top + h * (1 + MORE_SCREENS) && this.opts.onNeedMore) { this.opts.onNeedMore(); }
  };

  Grid.prototype.setActive = function (on) {
    this.active = on;
    U.toggleClass(this.tiles[this.focus], 'focused', on);
  };

  Grid.prototype.setFocus = function (i, noScroll) {
    if (!this.tiles.length) { return; }
    i = Math.max(0, Math.min(this.tiles.length - 1, i));
    U.removeClass(this.tiles[this.focus], 'focused');
    this.focus = i;
    if (this.active) { U.addClass(this.tiles[i], 'focused'); }
    if (!noScroll) { this.reveal(i); }
    if (this.opts.onFocus) { this.opts.onFocus(this.items[i], i); }
  };

  Grid.prototype.reveal = function (i) {
    var g = this.geo[i], box = this.box, pad = 24, s = this.sections[this.secOf[i]];
    // On a section's first row, bring its title into view too.
    var top = (g.top === this.geo[s.start].top ? s.top : g.top) - pad;
    var bottom = g.top + g.h + pad;
    this.attach(s); // now, not at the next hydrate: the focus may have jumped far
    if (top < box.scrollTop) {
      box.scrollTop = top;
    } else if (bottom > box.scrollTop + box.clientHeight) {
      box.scrollTop = bottom - box.clientHeight;
    }
    this.hydrateSoon();
  };

  /* Moves focus by screen rows, to the tile nearest the current one sideways. */
  Grid.prototype.moveRows = function (delta) {
    var r = this.rowOf[this.focus], target = r + delta, row, cur, x, best, bestD = Infinity, d, i, t;
    if (target < 0 || target >= this.rows.length) {
      if (delta > 0 && r < this.rows.length - 1) { target = this.rows.length - 1; } else { return false; }
    }
    cur = this.geo[this.focus];
    x = cur.left + cur.w / 2;
    row = this.rows[target];
    for (i = row.start; i < row.end; i++) {
      t = this.geo[i];
      d = Math.abs(t.left + t.w / 2 - x);
      if (d < bestD) { bestD = d; best = i; }
    }
    this.setFocus(best);
    return true;
  };

  /* Returns true if the key was used. Up from the top row is left to the caller. */
  Grid.prototype.key = function (k) {
    var f = this.focus, n = this.tiles.length;
    if (!n) { return false; }
    switch (k) {
      case KEY.LEFT:
        if (this.rows[this.rowOf[f]] && this.rows[this.rowOf[f]].start === f) { return false; } // to the sidebar
        this.setFocus(f - 1);
        return true;
      case KEY.RIGHT: if (f < n - 1) { this.setFocus(f + 1); } return true;
      case KEY.UP: return this.moveRows(-1);
      case KEY.DOWN: this.moveRows(1); return true;
      case KEY.CH_UP: if (!this.moveRows(-3)) { this.setFocus(0); } return true;
      case KEY.CH_DOWN: this.moveRows(3); return true;
      case KEY.OK:
        if (this.opts.onSelect) { this.opts.onSelect(this.items[f], f); }
        return true;
    }
    return false;
  };

  Grid.BLANK = BLANK;
  return Grid;
})();
