/**
 * Minimal structural DOM contracts shared by self-contained isolated-world CDP evaluators
 * and their `happy-dom` fixture unit tests. Keeps `tsconfig.server.json` free of lib `dom`.
 */

export interface DomStyle {
  display?: string;
  visibility?: string;
  opacity?: string;
}

export interface DomNode {
  readonly nodeType: number;
  readonly parentNode: DomNode | null;
  readonly textContent: string | null;
  readonly host?: DomElement | null;
}

export interface DomParentNode {
  querySelectorAll(selector: string): Iterable<DomElement>;
}

export interface DomShadowRoot extends DomParentNode {
  readonly host?: DomElement | null;
}

export interface DomElement extends DomNode, DomParentNode {
  readonly tagName: string;
  readonly className?: unknown;
  readonly hidden?: boolean;
  readonly style?: DomStyle;
  readonly shadowRoot?: DomShadowRoot | null;
  readonly innerText?: string;
  readonly childNodes?: Iterable<DomNode>;
  readonly disabled?: boolean;
  readonly type?: string;
  readonly value?: string;
  readonly alt?: string;
  readonly validationMessage?: string;
  readonly validity?: { readonly valid?: boolean } | null;
  getAttribute(name: string): string | null;
  closest?(selector: string): DomElement | null;
  matches?(selector: string): boolean;
  contains?(other: DomNode | null): boolean;
  checkVisibility?(opts?: object): boolean;
  click?(): void;
}

export interface DomDocument extends DomParentNode {
  readonly defaultView?: { getComputedStyle?(el: DomElement): DomStyle | null } | null;
  readonly body?: DomElement | null;
  readonly location?: { readonly href?: string } | null;
  readonly title?: string;
  getElementById(id: string): DomElement | null;
}
