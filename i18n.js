/* Trimaran – traduction du site. Le français est dans les pages ; les autres langues sont dans /i18n/<langue>.json */
(function(){
  var LANGS = {fr:"Français", en:"English", es:"Español", de:"Deutsch", it:"Italiano", pt:"Português", nl:"Nederlands", pl:"Polski", ru:"Русский", uk:"Українська", tr:"Türkçe", ar:"العربية", hi:"हिन्दी", id:"Bahasa Indonesia", ja:"日本語", ko:"한국어", zh:"中文"};
  function pick(){
    var q = (location.search.match(/[?&]lang=(\w\w)/) || [])[1];
    if (q && LANGS[q]) { try { localStorage.setItem("trimaran-lang", q); } catch(e){} return q; }
    try { var s = localStorage.getItem("trimaran-lang"); if (s && LANGS[s]) return s; } catch(e){}
    var l = navigator.languages || [navigator.language || "fr"];
    for (var i = 0; i < l.length; i++) { var k = String(l[i] || "").slice(0,2).toLowerCase(); if (LANGS[k]) return k; }
    return "en";
  }
  var LANG = pick(), DICT = {};
  function fill(s, v){ return v ? s.replace(/\{(\w+)\}/g, function(m, n){ return n in v ? v[n] : m; }) : s; }
  window.T = function(k, v){ return fill(DICT[k] || k, v); };
  window.SITE_LANG = LANG;
  var INLINE = {B:1, STRONG:1, I:1, EM:1, SMALL:1, BR:1, A:1};
  var norm = function(s){ return s.replace(/\s+/g, " ").trim(); };
  function walk(el){
    ["aria-label","placeholder","title","alt"].forEach(function(a){ if (el.hasAttribute && el.hasAttribute(a)) { var o = norm(el.getAttribute(a)); if (DICT[o]) el.setAttribute(a, DICT[o]); } });
    if (/^(SCRIPT|STYLE|svg|INPUT|TEXTAREA|CODE)$/.test(el.tagName) || el.hasAttribute("data-noi18n")) return;
    if (el.tagName === "SELECT") { [].forEach.call(el.options, function(o){ var t = norm(o.text); if (DICT[t]) o.text = DICT[t]; }); return; }
    var kids = el.children, inline = [].some.call(el.childNodes, function(n){ return n.nodeType === 3 && norm(n.data); }) || (kids.length === 0 && !!norm(el.innerHTML));
    for (var i = 0; i < kids.length; i++) if (!INLINE[kids[i].tagName] || kids[i].id) { inline = false; break; }
    if (inline) { var h = norm(el.innerHTML); if (DICT[h]) { el.innerHTML = DICT[h]; return; } }
    [].slice.call(el.childNodes).forEach(function(n){
      if (n.nodeType === 3) { var t = norm(n.data); if (t && DICT[t]) n.data = n.data.replace(t, DICT[t]); }
      else if (n.nodeType === 1) walk(n);
    });
  }
  function selector(){
    var host = document.querySelector("header .wrap, header .w"); if (!host) return;
    var s = document.createElement("select"); s.setAttribute("aria-label", "Langue"); s.setAttribute("data-noi18n", "");
    s.style.cssText = "font:600 14px Poppins,sans-serif;min-height:36px;padding:0 8px;border-radius:8px;border:1px solid #ffffff55;background:#0b2545;color:#fff;margin-left:auto";
    Object.keys(LANGS).forEach(function(k){ var o = document.createElement("option"); o.value = k; o.textContent = LANGS[k]; if (k === LANG) o.selected = true; s.appendChild(o); });
    s.onchange = function(){ try { localStorage.setItem("trimaran-lang", s.value); } catch(e){} location.href = location.pathname + location.hash; };
    host.appendChild(s);
  }
  function apply(){
    document.documentElement.lang = LANG; if (LANG === "ar") document.documentElement.dir = "rtl";
    var t = norm(document.title); if (DICT[t]) document.title = DICT[t];
    var md = document.querySelector('meta[name="description"]'); if (md && DICT[norm(md.content)]) md.content = DICT[norm(md.content)];
    walk(document.body);
    document.dispatchEvent(new Event("i18n-ready"));
  }
  function start(){
    selector();
    if (LANG === "fr") return;
    var go = function(L, last){ fetch("/i18n/" + L + ".json").then(function(r){ if(!r.ok) throw 0; return r.json(); }).then(function(d){ DICT = d; apply(); }).catch(function(){ if(!last) go("en", true); }); }; go(LANG, LANG === "en");
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start); else start();
})();
