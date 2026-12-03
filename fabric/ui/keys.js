// Keys and clicks that a Mac sends differently. Loaded before the modules that read keys.
//
// - Option (Alt) changes the character a letter types: Option+Z is "Ω", Option+H "˙", Option+A
//   "å", Option+E/U/I/N/` are dead keys. `letter` reads the key's position (event.code) when Alt
//   is held and the character is not a plain letter, so Alt+Z, Alt+H, Alt+A and Alt+O work there
//   too. Without Alt, and whenever Alt still types a letter (Windows, Linux), event.key decides,
//   so other keyboard layouts keep their own letters.
// - Control+click is a Mac's right click: WebKit sends a left press with ctrlKey and opens the
//   context menu on the press. `contextClick` names it, so the viewport treats it as a right
//   press (menu on release, no box) and subtracting from a selection uses Command there.
(root => {
  const isMac = nav => /Macintosh|Mac OS X/.test(String((nav ?? root.navigator)?.userAgent ?? ''));

  function letter(event) {
    const key = String(event?.key ?? '').toLowerCase();
    if (!event?.altKey || /^[a-z]$/.test(key)) return key;
    const code = /^Key([A-Z])$/.exec(String(event.code ?? ''));
    return code ? code[1].toLowerCase() : key;
  }

  const contextClick = (event, mac = isMac()) => !!mac && event?.button === 0 && !!event.ctrlKey && !event.metaKey;

  const api = {isMac, letter, contextClick};
  root.FabricKeys = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
