// Shared by the visual and CLI preview. A srcdoc frame gets fresh WebRTC globals,
// and connection hints can open sockets before CSP checks the request.
function writeArtifact(win, html) {
  const doc = win.document;
  for (const name of ["RTCPeerConnection", "webkitRTCPeerConnection"]) {
    Reflect.deleteProperty(win, name);
    if (typeof win[name] === "function") throw new Error("Cannot disable WebRTC in this browser.");
  }
  const inert = (value) => String(value).replace(/<(\/?)(iframe|frame|frameset|link|meta)(?=[\s/>])/gi, "<$1carbon-$2");
  const element = (name) => /^(?:iframe|frame|frameset|link|meta)$/i.test(name) ? "carbon-" + name : name;
  const create = doc.createElement.bind(doc);
  const createNS = doc.createElementNS.bind(doc);
  doc.createElement = (name, options) => create(element(name), options);
  doc.createElementNS = (ns, name, options) => createNS(ns, element(name), options);

  // String sinks include innerHTML, insertAdjacentHTML and document.write.
  win.trustedTypes?.createPolicy("default", {
    createHTML: inert,
    createScript: (code) => code,
  });
  const remove = win.Element.prototype.remove;
  new win.MutationObserver((records) => {
    for (const record of records) {
      for (const node of record.addedNodes) {
        if (node.nodeType !== 1) continue;
        if (node.matches("iframe,frame,frameset,link,meta")) remove.call(node);
        else for (const child of node.querySelectorAll("iframe,frame,frameset,link,meta")) remove.call(child);
      }
    }
  }).observe(doc, { childList: true, subtree: true });
  doc.write(inert(html));
}
