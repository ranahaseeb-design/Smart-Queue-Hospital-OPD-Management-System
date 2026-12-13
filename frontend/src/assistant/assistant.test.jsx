/** @vitest-environment jsdom */
// Smart OPD Care Navigator: reply formatting, history sent to the server, labels, and the
// launcher (floating trigger + in-page "Ask AI" link).
import { describe, expect, it, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QUICK_ACTIONS, UI_TEXT, clockTime, engineLabel, historyForServer, parseReply, parseSse, plainText, waitLabel } from './format.js';
import SmartOPDAssistant, { AskAiLink } from './SmartOPDAssistant.jsx';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  window.sessionStorage.clear();
});

describe('reply formatting', () => {
  it('turns "- " lines into a list and **bold** into bold segments, never HTML', () => {
    const blocks = parseReply('Best branch: **Gulberg**\n- about 5 min\n- 2.1 km away\n\n<b>not html</b>');
    expect(blocks).toHaveLength(3);
    expect(blocks[0]).toEqual({ type: 'p', segments: [{ text: 'Best branch: ' }, { text: 'Gulberg', bold: true }] });
    expect(blocks[1].type).toBe('list');
    expect(blocks[1].items).toHaveLength(2);
    expect(blocks[2].segments[0].text).toBe('<b>not html</b>');
  });

  it('wait labels in English and Roman Urdu', () => {
    expect(waitLabel(3)).toBe('under 5 min');
    expect(waitLabel(12.4)).toBe('~12 min');
    expect(waitLabel(12, 'ur')).toBe('~12 min');
    expect(waitLabel(2, 'ur')).toBe('5 min se kam');
    expect(waitLabel(null)).toBe('—');
  });

  it('engine label names the live Random Forest version or the baseline', () => {
    expect(engineLabel({ kind: 'random_forest', version: 'rf-20261115-1640' })).toBe('Random Forest rf-20261115-1640');
    expect(engineLabel({ kind: 'baseline', version: null })).toMatch(/Baseline/);
    expect(engineLabel(null)).toBeNull();
  });
});

describe('conversation sent to the server', () => {
  it('keeps user/assistant text only and drops local error bubbles', () => {
    const history = historyForServer([
      { role: 'user', text: 'hi' },
      { role: 'assistant', text: 'Hello', cards: [{ type: 'tokens', items: [] }] },
      { role: 'assistant', local: true, pendingError: true, text: 'Cannot reach the server' },
      { role: 'user', text: '  ' },
      { role: 'user', text: 'my token?' },
    ]);
    expect(history).toEqual([
      { role: 'user', content: 'hi' },
      { role: 'assistant', content: 'Hello' },
      { role: 'user', content: 'my token?' },
    ]);
  });

  it('caps the history at the last 20 turns', () => {
    const many = Array.from({ length: 30 }, (_, i) => ({ role: i % 2 ? 'assistant' : 'user', text: `m${i}` }));
    expect(historyForServer(many)).toHaveLength(20);
  });
});

describe('streaming helpers', () => {
  it('parses Server-Sent Events and keeps an incomplete tail for the next chunk', () => {
    const { events, rest } = parseSse('event: delta\ndata: {"text":"Hel"}\n\nevent: tool\ndata: {"name":"list_doctors"}\n\nevent: delta\ndata: {"te');
    expect(events).toEqual([
      { event: 'delta', data: { text: 'Hel' } },
      { event: 'tool', data: { name: 'list_doctors' } },
    ]);
    expect(rest).toBe('event: delta\ndata: {"te');
  });

  it('plain text for copy / read aloud and clock time stamps', () => {
    expect(plainText('Best: **Gulberg**, *Cancel token*')).toBe('Best: Gulberg, Cancel token');
    expect(clockTime(new Date(2026, 11, 11, 9, 5).getTime())).toBe('09:05');
    expect(clockTime(null)).toBe('');
  });
});

describe('quick actions', () => {
  it('has the five capabilities with English and Roman Urdu labels', () => {
    expect(QUICK_ACTIONS.map((q) => q.intent)).toEqual(['token_status', 'shortest_wait', 'choose_department', 'book_token', 'timings_documents']);
    expect(QUICK_ACTIONS.map((q) => q.en)).toEqual([
      'Check my token status',
      'Which branch has the shortest wait?',
      'Help me choose a department',
      'Book an OPD token via chat',
      'Hospital timings & required documents',
    ]);
    expect(QUICK_ACTIONS.every((q) => q.ur && q.ur !== q.en)).toBe(true);
    expect(UI_TEXT.en.disclaimer).toBe('I help route you to the right specialist; I do not provide medical diagnoses.');
  });
});

describe('launcher', () => {
  function mockFetch() {
    return vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      if (String(url).endsWith('/ai-assistant/status')) {
        return new Response(JSON.stringify({ mode: 'offline', reason: 'not_configured' }), { status: 200 });
      }
      return new Response(
        JSON.stringify({ mode: 'offline', reply: 'Tell me your symptoms in a sentence.', cards: [], emergency: null, notice: { reason: 'not_configured', text: 'offline' } }),
        { status: 200 }
      );
    });
  }

  it('floating trigger opens the Care Navigator drawer with the five quick actions', async () => {
    mockFetch();
    render(
      <MemoryRouter>
        <SmartOPDAssistant placement="public" />
      </MemoryRouter>
    );
    fireEvent.click(screen.getByRole('button', { name: /Ask Smart OPD AI/ }));
    expect(await screen.findByRole('dialog', { name: 'Smart OPD Care Navigator' })).toBeTruthy();
    for (const q of QUICK_ACTIONS) expect(screen.getByRole('button', { name: q.en })).toBeTruthy();
    expect(await screen.findByText(/chat AI offline/)).toBeTruthy();
  });

  it('"Ask AI" link opens the drawer and runs "Help me choose a department"', async () => {
    const fetchSpy = mockFetch();
    render(
      <MemoryRouter>
        <AskAiLink />
        <SmartOPDAssistant placement="patient" />
      </MemoryRouter>
    );
    fireEvent.click(screen.getByRole('button', { name: /Need help choosing a department or branch\? Ask AI/ }));
    expect(await screen.findByText('Tell me your symptoms in a sentence.')).toBeTruthy();
    const chatCall = fetchSpy.mock.calls.find(([url]) => String(url).endsWith('/ai-assistant/chat/stream'));
    const body = JSON.parse(chatCall[1].body);
    expect(body.intent).toBe('choose_department');
    expect(body.messages).toEqual([{ role: 'user', content: 'Help me choose a department' }]);
    await waitFor(() => expect(screen.getByRole('button', { name: /Clear chat/ }).disabled).toBe(false));
  });

  it('streams a typed answer, then offers copy, feedback and regenerate', async () => {
    const sse = (events) =>
      new Response(
        new ReadableStream({
          start(controller) {
            const enc = new TextEncoder();
            for (const [event, data] of events) controller.enqueue(enc.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
            controller.close();
          },
        }),
        { status: 200, headers: { 'content-type': 'text/event-stream' } }
      );
    const reply = "I'm doing well, thank you for asking!";
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      const u = String(url);
      if (u.endsWith('/ai-assistant/status')) return new Response(JSON.stringify({ mode: 'offline', reason: 'not_configured' }), { status: 200 });
      if (u.endsWith('/ai-assistant/feedback')) return new Response(JSON.stringify({ id: 1, rating: 'up' }), { status: 201 });
      return sse([
        ['delta', { text: "I'm doing well, " }],
        ['delta', { text: 'thank you for asking!' }],
        ['done', { mode: 'offline', reply, cards: [], emergency: null, topic: 'small_talk', notice: { reason: 'not_configured', text: 'offline' } }],
      ]);
    });
    render(
      <MemoryRouter>
        <SmartOPDAssistant placement="public" />
      </MemoryRouter>
    );
    fireEvent.click(screen.getByRole('button', { name: /Ask Smart OPD AI/ }));
    const box = await screen.findByRole('textbox', { name: UI_TEXT.en.placeholder });
    fireEvent.change(box, { target: { value: 'how are you' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    expect(await screen.findByText(reply)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Copy answer' })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Helpful' }));
    await waitFor(() => expect(fetchSpy.mock.calls.some(([url]) => String(url).endsWith('/ai-assistant/feedback'))).toBe(true));
    const fb = fetchSpy.mock.calls.find(([url]) => String(url).endsWith('/ai-assistant/feedback'));
    expect(JSON.parse(fb[1].body)).toMatchObject({ rating: 'up', question: 'how are you', reply, mode: 'offline', topic: 'small_talk' });

    const streamCalls = () => fetchSpy.mock.calls.filter(([url]) => String(url).endsWith('/chat/stream'));
    expect(streamCalls()).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Regenerate answer' }));
    await waitFor(() => expect(streamCalls()).toHaveLength(2));
    expect(JSON.parse(streamCalls()[1][1].body).messages).toEqual([{ role: 'user', content: 'how are you' }]);
    expect(await screen.findByText(reply)).toBeTruthy();
  });
});
