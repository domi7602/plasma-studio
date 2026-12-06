(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  } else {
    root.PlasmaStudioPaths = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  function fileUriFromPath(filePath) {
    if (!filePath) return '';
    const normalized = String(filePath).replace(/\\/g, '/');
    const encoded = normalized
      .split('/')
      .map((part, index) => (index === 0 ? part : encodeURIComponent(part)))
      .join('/');
    return `file://${encoded.startsWith('/') ? '' : '/'}${encoded}`;
  }

  function fileUriToPath(uri) {
    if (!uri) return '';
    if (!String(uri).startsWith('file://')) return String(uri);
    try {
      const url = new URL(uri);
      let pathname = decodeURIComponent(url.pathname);
      if (url.host && url.host !== 'localhost') {
        pathname = `//${url.host}${pathname}`;
      }
      // file:///C:/... -> C:/...
      if (/^\/[A-Za-z]:\//.test(pathname)) pathname = pathname.slice(1);
      return pathname;
    } catch {
      return String(uri).slice(7);
    }
  }

  return { fileUriFromPath, fileUriToPath };
});
