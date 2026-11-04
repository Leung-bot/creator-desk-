const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;
const CHANNEL_ID = /^UC[A-Za-z0-9_-]{22}$/;
const ALLOWED_HOSTS = new Set(['youtube.com', 'www.youtube.com', 'm.youtube.com', 'youtu.be']);

function invalid(message = 'Enter a valid YouTube channel or video link.') {
  return new Error(message);
}

function decodePath(pathname) {
  try {
    return pathname.split('/').map((part) => decodeURIComponent(part));
  } catch {
    throw invalid('The YouTube link contains invalid encoding.');
  }
}

function parsed(kind, value) {
  return { kind, value, key: `${kind}:${value}` };
}

export function parseYouTubeInput(raw) {
  if (typeof raw !== 'string' || !raw.trim()) throw invalid();
  const input = raw.trim();
  if (/\s/.test(input)) throw invalid();
  try {
    decodeURIComponent(input);
  } catch {
    throw invalid('The YouTube link contains invalid encoding.');
  }

  if (input.startsWith('@')) {
    if (/^@[^\s/\\?#]{1,160}$/.test(input)) return parsed('handle', input.slice(1).toLowerCase());
    throw invalid();
  }

  let candidate = input;
  if (/^(?:youtube\.com|www\.youtube\.com|m\.youtube\.com|youtu\.be)(?:[/:?#]|$)/i.test(candidate)) candidate = `https://${candidate}`;
  let url;
  try { url = new URL(candidate); } catch { throw invalid(); }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || !ALLOWED_HOSTS.has(url.hostname.toLowerCase())) throw invalid();
  const pathname = url.pathname.length > 1 && url.pathname.endsWith('/') ? url.pathname.slice(0, -1) : url.pathname;
  const parts = decodePath(pathname);
  if (url.hostname.toLowerCase() === 'youtu.be') {
    if (parts.length !== 2 || !VIDEO_ID.test(parts[1])) throw invalid();
    return parsed('video', parts[1]);
  }
  if ((parts.length === 2 || (parts.length === 3 && parts[2] === 'videos')) && /^@[\s\S]+$/.test(parts[1])) {
    const handle = parts[1].slice(1);
    if (!handle || handle.length > 160 || /[\s/\\?#]/.test(handle)) throw invalid();
    return parsed('handle', handle.toLowerCase());
  }
  if (parts[1] === 'channel' && ((parts.length === 3 && CHANNEL_ID.test(parts[2])) || (parts.length === 4 && parts[3] === 'videos' && CHANNEL_ID.test(parts[2])))) {
    return parsed('channel', parts[2]);
  }
  if (parts[1] === 'channel') throw invalid();
  if (parts.length === 2 && ['shorts', 'live'].includes(parts[1])) throw invalid();
  if (parts.length === 3 && ['shorts', 'live'].includes(parts[1]) && VIDEO_ID.test(parts[2])) return parsed('video', parts[2]);
  if (parts.length === 2 && parts[1] === 'watch') {
    const id = url.searchParams.get('v');
    if (id && VIDEO_ID.test(id)) return parsed('video', id);
  }
  throw invalid();
}

export function parseYouTubeList(text) {
  if (typeof text !== 'string') throw invalid('Paste YouTube links as text.');
  if (text.length > 300000) throw invalid('The pasted list is too long (maximum 300,000 characters).');
  const rows = text.split(/\r?\n/).map((input, index) => ({ input: input.trim(), row: index + 1 })).filter(({ input }) => input);
  if (!rows.length) throw invalid('Paste at least one YouTube link.');
  if (rows.length > 1000) throw invalid('The pasted list can contain at most 1,000 nonempty rows.');
  const items = [], errors = [];
  let duplicates = 0;
  const seen = new Set();
  for (const { input, row } of rows) {
    try {
      const item = { ...parseYouTubeInput(input), input, row };
      if (seen.has(item.key)) duplicates++;
      else { seen.add(item.key); items.push(item); }
    } catch (error) {
      errors.push({ row, message: error.message });
    }
  }
  return { items, errors, duplicates };
}
