// Minimal typing for the jsdom API used by the chart SVG tests (the package ships no declarations and
// @types/jsdom is not a dependency).
declare module "jsdom" {
  export class JSDOM {
    constructor(html?: string);
    readonly window: Window & typeof globalThis;
  }
}
