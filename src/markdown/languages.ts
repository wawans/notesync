import {
  LanguageDescription,
  LanguageSupport,
  StreamLanguage,
  type StreamParser,
} from '@codemirror/language';

const stream = (parser: StreamParser<unknown>) =>
  new LanguageSupport(StreamLanguage.define(parser));

/** For code blocks, in the editor and in the preview. Each one is loaded when it is first needed. */
export const languages: readonly LanguageDescription[] = [
  LanguageDescription.of({
    name: 'JavaScript',
    alias: ['js', 'jsx', 'mjs', 'cjs', 'node'],
    load: async () => (await import('@codemirror/lang-javascript')).javascript({ jsx: true }),
  }),
  LanguageDescription.of({
    name: 'TypeScript',
    alias: ['ts', 'tsx', 'mts'],
    load: async () =>
      (await import('@codemirror/lang-javascript')).javascript({ jsx: true, typescript: true }),
  }),
  LanguageDescription.of({
    name: 'JSON',
    alias: ['json5', 'jsonc'],
    load: async () => (await import('@codemirror/lang-json')).json(),
  }),
  LanguageDescription.of({
    name: 'HTML',
    alias: ['htm', 'vue', 'svelte'],
    load: async () => (await import('@codemirror/lang-html')).html(),
  }),
  LanguageDescription.of({
    name: 'CSS',
    alias: ['scss', 'less'],
    load: async () => (await import('@codemirror/lang-css')).css(),
  }),
  LanguageDescription.of({
    name: 'Python',
    alias: ['py', 'python3'],
    load: async () => (await import('@codemirror/lang-python')).python(),
  }),
  LanguageDescription.of({
    name: 'Go',
    alias: ['golang'],
    load: async () => (await import('@codemirror/lang-go')).go(),
  }),
  LanguageDescription.of({
    name: 'Rust',
    alias: ['rs'],
    load: async () => (await import('@codemirror/lang-rust')).rust(),
  }),
  LanguageDescription.of({
    name: 'Java',
    load: async () => (await import('@codemirror/lang-java')).java(),
  }),
  LanguageDescription.of({
    name: 'C++',
    alias: ['c', 'cpp', 'cc', 'h', 'hpp', 'arduino'],
    load: async () => (await import('@codemirror/lang-cpp')).cpp(),
  }),
  LanguageDescription.of({
    name: 'PHP',
    load: async () => (await import('@codemirror/lang-php')).php({ plain: true }),
  }),
  LanguageDescription.of({
    name: 'SQL',
    alias: ['mysql', 'postgresql', 'postgres', 'psql', 'sqlite'],
    load: async () => (await import('@codemirror/lang-sql')).sql(),
  }),
  LanguageDescription.of({
    name: 'XML',
    alias: ['svg', 'rss', 'xsd'],
    load: async () => (await import('@codemirror/lang-xml')).xml(),
  }),
  LanguageDescription.of({
    name: 'YAML',
    alias: ['yml'],
    load: async () => (await import('@codemirror/lang-yaml')).yaml(),
  }),
  LanguageDescription.of({
    name: 'Markdown',
    alias: ['md'],
    load: async () => (await import('@codemirror/lang-markdown')).markdown(),
  }),
  LanguageDescription.of({
    name: 'Shell',
    alias: ['sh', 'bash', 'zsh', 'console', 'shellsession'],
    load: async () => stream((await import('@codemirror/legacy-modes/mode/shell')).shell),
  }),
  LanguageDescription.of({
    name: 'Dockerfile',
    alias: ['docker'],
    load: async () => stream((await import('@codemirror/legacy-modes/mode/dockerfile')).dockerFile),
  }),
  LanguageDescription.of({
    name: 'C#',
    alias: ['cs', 'csharp'],
    load: async () => stream((await import('@codemirror/legacy-modes/mode/clike')).csharp),
  }),
  LanguageDescription.of({
    name: 'Kotlin',
    alias: ['kt'],
    load: async () => stream((await import('@codemirror/legacy-modes/mode/clike')).kotlin),
  }),
  LanguageDescription.of({
    name: 'Swift',
    load: async () => stream((await import('@codemirror/legacy-modes/mode/swift')).swift),
  }),
  LanguageDescription.of({
    name: 'Ruby',
    alias: ['rb'],
    load: async () => stream((await import('@codemirror/legacy-modes/mode/ruby')).ruby),
  }),
  LanguageDescription.of({
    name: 'Lua',
    load: async () => stream((await import('@codemirror/legacy-modes/mode/lua')).lua),
  }),
  LanguageDescription.of({
    name: 'TOML',
    load: async () => stream((await import('@codemirror/legacy-modes/mode/toml')).toml),
  }),
  LanguageDescription.of({
    name: 'INI',
    alias: ['conf', 'env', 'properties'],
    load: async () => stream((await import('@codemirror/legacy-modes/mode/properties')).properties),
  }),
  LanguageDescription.of({
    name: 'Nginx',
    load: async () => stream((await import('@codemirror/legacy-modes/mode/nginx')).nginx),
  }),
  LanguageDescription.of({
    name: 'PowerShell',
    alias: ['ps1', 'pwsh'],
    load: async () => stream((await import('@codemirror/legacy-modes/mode/powershell')).powerShell),
  }),
  LanguageDescription.of({
    name: 'Diff',
    alias: ['patch'],
    load: async () => stream((await import('@codemirror/legacy-modes/mode/diff')).diff),
  }),
];

/** Understands what people write after the backticks, such as "ts" or "js title=app.js". */
export function findLanguage(info: string): LanguageDescription | null {
  const name = /^[^\s{,]+/.exec(info.trim())?.[0];
  return name ? LanguageDescription.matchLanguageName(languages, name, false) : null;
}
