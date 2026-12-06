declare module 'saxen' {
  export class Parser {
    on(event: 'error' | 'attention', listener: () => void): void;
    on(event: 'openTag', listener: (name: string, attributes: () => Record<string, string | undefined>) => void): void;
    parse(xml: string): void;
  }
}
