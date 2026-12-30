import { EventEmitter as Emitter } from "node:events";

/** What a test sees of the views and windows made, and how tall their asks say they are. */
export interface FakeElectron {
  height: number;
  readonly views: unknown[];
  readonly windows: unknown[];
}

/** As much of Electron as an ask's card, place and window use, which runs only in its own binary. */
export const fakeElectron = (fake: FakeElectron) => {
  class Contents extends Emitter {
    closed = false;
    readonly ran: string[] = [];
    setVisualZoomLevelLimits = async () => {};
    setWindowOpenHandler = () => {};
    isDestroyed = () => this.closed;
    focused = false;
    isFocused = () => this.focused;
    focus = () => {
      this.focused = true;
    };
    getZoomFactor = () => 1;
    close = () => {
      this.closed = true;
    };
    loadURL = async () => void this.emit("did-finish-load");
    executeJavaScript = async (script: string) => {
      this.ran.push(script);
      return fake.height;
    };
  }
  class WebContentsView {
    readonly webContents = new Contents();
    visible = true;
    bounds = { x: 0, y: 0, width: 0, height: 0 };
    readonly options: { webPreferences: Electron.WebPreferences };
    constructor(options: { webPreferences: Electron.WebPreferences }) {
      this.options = options;
      fake.views.push(this);
    }
    setVisible = (visible: boolean) => {
      this.visible = visible;
    };
    setBorderRadius = () => {};
    setBackgroundColor = () => {};
    getVisible = () => this.visible;
    getBounds = () => this.bounds;
    setBounds = (bounds: Electron.Rectangle) => {
      this.bounds = bounds;
    };
  }
  class Window extends Emitter {
    readonly webContents = new Contents();
    readonly children: unknown[] = [];
    readonly contentView = {
      addChildView: (view: unknown) => this.children.push(view),
      removeChildView: (view: unknown) => this.children.splice(this.children.indexOf(view), 1),
    };
    size = [1200, 800];
    destroyed = false;
    constructor() {
      super();
      fake.windows.push(this);
    }
    getContentSize = () => this.size;
    getContentBounds = () => ({ x: 300, y: 50, width: this.size[0], height: this.size[1] });
    getSize = () => this.size;
    setContentSize = () => {};
    setPosition = () => {};
    showInactive = () => {};
    hide = () => {};
    isVisible = () => false;
    isDestroyed = () => this.destroyed;
    loadURL = () => this.webContents.loadURL();
    destroy = () => {
      this.destroyed = true;
      this.emit("closed");
    };
  }
  return {
    app: new Emitter(),
    BrowserWindow: Window,
    screen: {
      getCursorScreenPoint: () => ({ x: 0, y: 0 }),
      getDisplayNearestPoint: () => ({ workArea: { x: 0, y: 0, width: 1200, height: 800 } }),
    },
    WebContentsView,
  };
};
