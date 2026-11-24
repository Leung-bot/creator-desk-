// Test boundary for the browser's native dialog. Browser QA checks native Tab
// containment; this fixture exercises the app's lifecycle, repaint and callbacks.
export function installAgentDom(doc = {}) {
  const dialogs = [];
  doc.activeElement ??= null;
  const node = (dataset = {}) => ({
    dataset, disabled: false, tabIndex: 0,
    getClientRects() {return [{}];},
    contains(other) {return this===other;},
    focus() {doc.activeElement = this;},
    hasAttribute(name) {
      const key = name.replace(/^data-/, '').replace(/-([a-z])/g, (_, c) => c.toUpperCase());
      return Object.hasOwn(this.dataset, key);
    },
    closest() {return this;}
  });
  doc.body = {append(dialog) {dialog.isConnected = true; dialogs.push(dialog);}};
  doc.createElement = name => {
    if (name !== 'dialog') throw Error('Unexpected DOM element in dialog fixture');
    const close = node({agentClose: ''}), task = node({agentTask:''}), refresh=node({agentRefresh:''}), title = node(), scroll = {scrollTop: 0};
    title.tabIndex=-1;
    const content = {
      _html: '', details: [], controls: [],
      get innerHTML() {return this._html;},
      set innerHTML(value) {
        this._html = value;
        this.details = [...value.matchAll(/<details[^>]*data-agent-section="([^"]+)"([^>]*)>/g)].map(m => ({dataset: {agentSection: m[1]}, open: /\bopen\b/.test(m[2])}));
        this.controls = [...value.matchAll(/<button[^>]*data-agent-focus="([^"]+)"[^>]*>/g)].map(m => node({agentFocus: m[1]}));
      },
      contains(active) {return this.controls.includes(active);},
      querySelectorAll(selector) {return selector.startsWith('details') ? this.details : this.controls;}
    };
    const dialog = {
      open: false, isConnected: false, attributes: {}, content, scroll, closeButton: close, taskButton:task, title,
      contains(active) {return [close,task,refresh,title].includes(active)||content.contains(active);},
      querySelectorAll() {return [task,refresh,close,...content.controls];},
      setAttribute(key, value) {this.attributes[key] = value;},
      querySelector(selector) {
        return {'[data-agent-content]': content, '[data-agent-scroll]': scroll, '[data-agent-title]': title}[selector] ?? null;
      },
      showModal() {this.open = true; close.focus();},
      close() {this.open = false; this.onclose?.();},
      remove() {this.isConnected = false;}
    };
    return dialog;
  };
  return {document: doc, dialogs, node, get current() {return dialogs.findLast(d => d.isConnected);}};
}
