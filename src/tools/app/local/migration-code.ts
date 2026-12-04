export interface Location {
  file: string;
  line: number;
}

interface StartupLocation extends Location {
  class: string;
}

export interface StartupInventory {
  declarations: StartupLocation[];
  registrations: StartupLocation[];
}

interface Evidence<T = Location> {
  count: number;
  samples: T[];
}

export function emptyCodeInventory() {
  return {
    functionNameAttributes: evidence(),
    startup: evidence<StartupLocation>(),
    loggerParameters: evidence(),
    asyncCollectors: evidence(),
    binders: evidence(),
    executionContext: evidence(),
    newtonsoftAttributes: evidence(),
    outputParameters: evidence(),
    httpTriggers: evidence(),
    timerTriggers: evidence(),
    bindingAttributes: evidence<Location & { attribute: string }>(),
    durableApis: evidence(),
    webJobsImports: evidence(),
  };
}

export type CodeInventory = ReturnType<typeof emptyCodeInventory>;

const SAMPLE_LIMIT = 10;

function evidence<T = Location>(): Evidence<T> {
  return { count: 0, samples: [] };
}

function record<T>(entry: Evidence<T>, location: T): void {
  entry.count++;
  if (entry.samples.length < SAMPLE_LIMIT) entry.samples.push(location);
}

function maskSource(source: string): string {
  const starts = /\/\/|\/\*|"{3,}|@"|"|'/g;
  const literal = /@"(?:""|[^"])*"|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])+'/y;
  const chunks: string[] = [];
  let cursor = 0;
  for (let match = starts.exec(source); match; match = starts.exec(source)) {
    const token = match[0];
    let end: number;
    if (token === '//' || token === '/*' || token.length >= 3) {
      const delimiter = token === '//' ? '\n' : token === '/*' ? '*/' : token;
      const close = source.indexOf(delimiter, starts.lastIndex);
      end = close < 0 ? source.length : close + delimiter.length;
    } else {
      literal.lastIndex = match.index;
      end = literal.test(source) ? literal.lastIndex : starts.lastIndex;
    }
    chunks.push(source.slice(cursor, match.index), source.slice(match.index, end).replace(/[^\n]/g, ' '));
    cursor = end;
    starts.lastIndex = end;
  }
  chunks.push(source.slice(cursor));
  return chunks.join('');
}

function closeParen(source: string, open: number): number {
  let depth = 1;
  for (let i = open + 1; i < source.length; i++) {
    if (source[i] === '(') depth++;
    if (source[i] === ')' && --depth === 0) return i;
  }
  return -1;
}

interface Attribute {
  name: string;
  index: number;
  args: string;
}

function readAttributes(source: string, start: number): { items: Attribute[]; end: number } | undefined {
  const items: Attribute[] = [];
  let cursor = start + 1;
  const head = /\s*(?:(?:assembly|module|return|method|field|property|param|type|event|typevar)\s*:\s*)?((?:(?:\w+\s*::|\w+\s*\.)\s*)*@?\w+)\s*/y;
  while (cursor < source.length) {
    head.lastIndex = cursor;
    const match = head.exec(source);
    if (!match) return undefined;
    const name = match[1].match(/\w+$/)?.[0].replace(/Attribute$/, '') ?? '';
    cursor = head.lastIndex;
    let args = '';
    if (source[cursor] === '(') {
      const end = closeParen(source, cursor);
      if (end < 0) return undefined;
      args = source.slice(cursor + 1, end);
      cursor = end + 1;
    }
    items.push({ name, index: match.index + match[0].indexOf(match[1]), args });
    const separator = /\s*([,\]])/y;
    separator.lastIndex = cursor;
    const next = separator.exec(source);
    if (!next) return undefined;
    cursor = separator.lastIndex;
    if (next[1] === ']') return { items, end: cursor };
  }
  return undefined;
}

function parametersAfter(source: string, start: number): { text: string; offset: number } | undefined {
  const tail = /\s*/y;
  let cursor = start;
  do {
    tail.lastIndex = cursor;
    cursor = tail.exec(source) ? tail.lastIndex : cursor;
    if (source[cursor] !== '[') break;
    const group = readAttributes(source, cursor);
    if (!group) return undefined;
    cursor = group.end;
  } while (cursor < source.length);
  const signature = /[^([{;=]*\w\s*(?:<[^<>]*>\s*)?\(/y;
  signature.lastIndex = cursor;
  if (!signature.test(source)) return undefined;
  const open = signature.lastIndex - 1;
  const end = closeParen(source, open);
  return end < 0 ? undefined : { text: source.slice(open + 1, end), offset: open + 1 };
}

export function summarizeStartup(code: CodeInventory, startup: StartupInventory): void {
  const declared = new Set(startup.declarations.map(at => at.class));
  for (const at of startup.declarations) record(code.startup, at);
  const registered = new Set<string>();
  for (const at of startup.registrations) {
    if (declared.has(at.class.split('.').at(-1) ?? at.class) || registered.has(at.class)) continue;
    registered.add(at.class);
    record(code.startup, at);
  }
}

export function locateMigrationCode(file: string, source: string, code: CodeInventory, startup: StartupInventory): boolean {
  const text = maskSource(source);
  const newlines = [...text.matchAll(/\n/g)].map(match => match.index);
  function location(index: number): Location {
    let low = 0;
    let high = newlines.length;
    while (low < high) {
      const mid = (low + high) >>> 1;
      if (newlines[mid] < index) low = mid + 1;
      else high = mid;
    }
    return { file, line: low + 1 };
  }

  const stjImport = /\busing\s+(?:global::)?System\.Text\.Json\.Serialization\s*;/.test(text);
  const newtonsoftImport = /\busing\s+(?:global::)?Newtonsoft\.Json\s*;/.test(text);
  let isolated = false;
  const boundOut = /\s*out\s+/y;
  for (const match of text.matchAll(/\bclass\s+(@?\w+)(?:\s*\([^{};]*\))?\s*:\s*(?:[\w.]+\s*::\s*)?(?:\w+\s*\.\s*)*FunctionsStartup\b/g)) {
    startup.declarations.push({ ...location(match.index), class: match[1] });
  }
  for (const bracket of text.matchAll(/\[/g)) {
    const group = readAttributes(text, bracket.index);
    if (!group) continue;
    for (const attribute of group.items) {
      const at = location(attribute.index);
      if (/(?:Trigger|Input|Output)$/.test(attribute.name)
         || /^(?:Blob|Queue|Table|CosmosDB|DocumentDB|ServiceBus|EventHub|EventGrid|SignalR|SignalRConnectionInfo|DurableClient|OrchestrationClient|SendGrid|Kafka|RabbitMQ|TwilioSms)$/i.test(attribute.name)) {
        record(code.bindingAttributes, { ...at, attribute: attribute.name });
      }
      switch (attribute.name) {
        case 'FunctionName': {
          record(code.functionNameAttributes, at);
          const parameters = parametersAfter(text, group.end);
          if (!parameters) break;
          const logger = /\bILogger\s*(?:<[\w\s.,:<>?[\]]+?>\s*)?\??\s+@?\w+/g;
          for (const match of parameters.text.matchAll(logger)) record(code.loggerParameters, location(parameters.offset + match.index));
          break;
        }
        case 'Function':
          isolated = true;
          break;
        case 'FunctionsStartup': {
          const type = /\btypeof\s*\(\s*(?:global::\s*)?([@\w.]+)\s*\)/.exec(attribute.args)?.[1];
          if (type) startup.registrations.push({ ...at, class: type });
          break;
        }
        case 'HttpTrigger':
          record(code.httpTriggers, at);
          break;
        case 'TimerTrigger':
          record(code.timerTriggers, at);
          break;
        default:
          if (/^Json(?:Property|Object|Array|Dictionary|Container|ISerializable)$/.test(attribute.name)
             || (/^Json(?:Converter|Ignore|Required|Constructor|ExtensionData)$/.test(attribute.name)
                && (newtonsoftImport || !stjImport)
                && !/^System\s*\.\s*Text\s*\.\s*Json\s*\.\s*Serialization/.test(text.slice(attribute.index, attribute.index + 80).replace(/^global::\s*/, '')))) {
            record(code.newtonsoftAttributes, at);
          }
      }
    }
    boundOut.lastIndex = group.end;
    if (boundOut.test(text)) record(code.outputParameters, location(bracket.index));
  }

  const usages: [RegExp, Evidence][] = [
    [/\bIAsyncCollector\s*</g, code.asyncCollectors],
    [/\b(?:I?Binder)\b/g, code.binders],
    [/\bExecutionContext\b/g, code.executionContext],
    [/\bIDurable(?:OrchestrationContext|OrchestrationClient|ActivityContext|EntityContext|EntityClient|Client)\b/g, code.durableApis],
    [/\busing\s+(?:(?:static|@\w+|\w+\s*=)\s+)?(?:global::)?Microsoft\s*\.\s*Azure\s*\.\s*WebJobs\b/g, code.webJobsImports],
  ];
  for (const [pattern, target] of usages) {
    for (const match of text.matchAll(pattern)) record(target, location(match.index));
  }
  return isolated;
}
