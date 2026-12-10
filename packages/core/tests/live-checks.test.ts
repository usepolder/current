import { describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_BREAKPOINT_WIDTHS,
  LIVE_CHECKS,
  probeLivePages,
  requestedWidths,
  isPreviewUrl,
  PROBE_VIEWPORT_HEIGHT,
  type FocusStop,
  type LiveFacts,
  type LiveProbe,
  CONTRAST_INSTALL_HINT,
  REAL_SCREEN_READERS,
  SCREEN_READER_DRIVERS,
  TEXT_EXPANSION_RATIO,
  parseAnnouncement,
  requestedDriver,
  toClassicScript,
  type ContrastFinding,
  type ContrastProbe,
  type ExpansionProbe,
  type PageProber,
  type ReaderReading,
  type ScreenReaderProbe,
  type ScreenReaderStop,
  type StateProbe,
  type ViewportProbe,
} from '@usepolder/current-core';

const keyboard = LIVE_CHECKS['code.keyboard'];
const breakpoints = LIVE_CHECKS['code.breakpoints'];
const states = LIVE_CHECKS['code.states'];
const screenreader = LIVE_CHECKS['code.screenreader'];
const expansion = LIVE_CHECKS['code.text-expansion'];
const contrast = LIVE_CHECKS['code.contrast'];

function stop(overrides: Partial<FocusStop> = {}): FocusStop {
  return { tag: 'button', role: null, name: 'Save', focusVisible: true, native: true, ...overrides };
}

function state(overrides: Partial<StateProbe> = {}): StateProbe {
  return {
    tag: 'button',
    role: null,
    name: 'Save',
    hover: true,
    pressed: true,
    focus: true,
    formField: false,
    ...overrides,
  };
}

function viewport(width: number, overrides: Partial<ViewportProbe> = {}): ViewportProbe {
  return {
    width,
    height: PROBE_VIEWPORT_HEIGHT,
    horizontalScroll: false,
    scrollWidth: width,
    clientWidth: width,
    overflowing: [],
    ...overrides,
  };
}

/** A named, roled, stateless-by-nature control: the clean case. */
function heard(overrides: Partial<ScreenReaderStop> = {}): ScreenReaderStop {
  return {
    tag: 'button',
    role: null,
    phrase: 'button, Save',
    spokenRole: 'button',
    name: 'Save',
    spokenState: false,
    expectsState: false,
    ...overrides,
  };
}

function reader(overrides: Partial<ScreenReaderProbe> = {}): ScreenReaderProbe {
  return { stops: [heard()], silent: [], ...overrides };
}

/** Text that meets AA. */
function measured(overrides: Partial<ContrastFinding> = {}): ContrastFinding {
  return {
    tag: 'p',
    path: '/html[1]/body[1]/p[1]',
    resolved: true,
    passes: true,
    message: 'The contrast ratio of text with its background meets WCAG AA requirements',
    ...overrides,
  };
}

function contrastProbe(overrides: Partial<ContrastProbe> = {}): ContrastProbe {
  return { findings: [measured()], ...overrides };
}

/** One width that held under expansion. */
function stressed(width: number, overrides: Partial<ExpansionProbe> = {}): ExpansionProbe {
  return {
    width,
    textNodes: 3,
    chars: 42,
    viewportOverflow: false,
    overflowBy: 0,
    clipped: [],
    spilling: [],
    ...overrides,
  };
}

function probe(overrides: Partial<LiveProbe> = {}): LiveProbe {
  return {
    url: 'http://localhost:6006/iframe.html?id=button--primary',
    interactiveCount: 1,
    focusStops: [stop()],
    unreachable: [],
    viewports: DEFAULT_BREAKPOINT_WIDTHS.map((w) => viewport(w)),
    states: [state()],
    screenReader: reader(),
    expansion: DEFAULT_BREAKPOINT_WIDTHS.map((w) => stressed(w)),
    contrast: contrastProbe(),
    ...overrides,
  };
}

function facts(overrides: Partial<LiveFacts> = {}): LiveFacts {
  return { componentName: 'Button', probe: probe(), absence: null, ...overrides };
}

describe('code.keyboard (CO3)', () => {
  it('answers Yes when every interactive element is reachable, focus-visible and native', () => {
    const r = keyboard(facts());
    expect(r.answer).toBe('Yes');
    expect(r.evidence).toContain('native controls');
  });

  it('answers No when an interactive element cannot be reached by Tab', () => {
    const r = keyboard(
      facts({
        probe: probe({
          interactiveCount: 2,
          focusStops: [stop()],
          unreachable: ['<div[role=button]> "Dismiss"'],
        }),
      }),
    );
    expect(r.answer).toBe('No');
    expect(r.evidence).toContain('1 of 2');
    expect(r.evidence).toContain('Dismiss');
  });

  it('answers No when a Tab stop has no focus indicator', () => {
    const r = keyboard(
      facts({ probe: probe({ focusStops: [stop({ focusVisible: false, name: 'Search' })] }) }),
    );
    expect(r.answer).toBe('No');
    expect(r.evidence).toContain('WCAG 2.4.7');
    expect(r.evidence).toContain('Search');
  });

  // Unreachable is the worse failure and must not be masked by a missing ring.
  it('reports unreachable elements before focus indicators', () => {
    const r = keyboard(
      facts({
        probe: probe({
          interactiveCount: 2,
          focusStops: [stop({ focusVisible: false })],
          unreachable: ['<button> "Later"'],
        }),
      }),
    );
    expect(r.evidence).toContain('cannot be reached');
  });

  it('answers N/A for a custom widget, because activation keys are unverifiable', () => {
    const r = keyboard(
      facts({
        probe: probe({
          focusStops: [stop({ tag: 'div', role: 'button', native: false, name: 'Toggle' })],
        }),
      }),
    );
    expect(r.answer).toBe('N/A');
    expect(r.evidence).toContain('Space/Enter/arrow');
  });

  it('answers N/A when the preview has nothing interactive in it', () => {
    const r = keyboard(facts({ probe: probe({ interactiveCount: 0, focusStops: [] }) }));
    expect(r.answer).toBe('N/A');
    expect(r.evidence).toContain('nothing to reach');
  });

  // The absence contract: never No. A missing or broken preview must not
  // read as a component that fails its keyboard norm.
  it('answers N/A with a hint when no preview is mapped', () => {
    const r = keyboard(facts({ probe: null, absence: 'unmapped' }));
    expect(r.answer).toBe('N/A');
    expect(r.evidence).toContain('preview:');
  });

  it('answers N/A with an install hint when no prober is available', () => {
    const r = keyboard(facts({ probe: null, absence: 'no-prober' }));
    expect(r.answer).toBe('N/A');
    expect(r.evidence).toContain('playwright');
  });

  it('answers N/A and surfaces the error when the preview would not load', () => {
    const r = keyboard(
      facts({ probe: null, absence: 'unreachable', absenceDetail: 'net::ERR_CONNECTION_REFUSED' }),
    );
    expect(r.answer).toBe('N/A');
    expect(r.evidence).toContain('ERR_CONNECTION_REFUSED');
  });
});

describe('code.breakpoints (CO6)', () => {
  it('answers Yes when nothing overflows at any probed width', () => {
    const r = breakpoints(facts());
    expect(r.answer).toBe('Yes');
    expect(r.evidence).toContain('320');
  });

  it('answers No and names the width and culprit when content overflows', () => {
    const r = breakpoints(
      facts({
        probe: probe({
          viewports: DEFAULT_BREAKPOINT_WIDTHS.map((w) =>
            w === 320
              ? viewport(w, {
                  horizontalScroll: true,
                  scrollWidth: 412,
                  overflowing: ['div.actions'],
                })
              : viewport(w),
          ),
        }),
      }),
    );
    expect(r.answer).toBe('No');
    expect(r.evidence).toContain('320px: overflows by 92px');
    expect(r.evidence).toContain('div.actions');
  });

  it('fails on an element past the edge even without a document scrollbar', () => {
    const r = breakpoints(
      facts({
        probe: probe({
          viewports: [viewport(320, { overflowing: ['span.label'] }), ...[375, 768, 1024, 1280, 1920].map((w) => viewport(w))],
        }),
      }),
    );
    expect(r.answer).toBe('No');
    expect(r.evidence).toContain('span.label');
  });

  it('only judges the widths its norm asked for', () => {
    const r = breakpoints(
      facts({ probe: probe({ viewports: [viewport(320), viewport(768, { horizontalScroll: true, scrollWidth: 900 })] }) }),
      { widths: [320] },
    );
    expect(r.answer).toBe('Yes');
  });

  it('answers N/A rather than Yes when a requested width was never probed', () => {
    const r = breakpoints(facts({ probe: probe({ viewports: [viewport(320)] }) }), {
      widths: [320, 768],
    });
    expect(r.answer).toBe('N/A');
    expect(r.evidence).toContain('768px');
  });

  it('answers N/A when there is no probe', () => {
    expect(breakpoints(facts({ probe: null, absence: 'unmapped' })).answer).toBe('N/A');
  });
});

describe('a preview that drew nothing (CO6, CO10)', () => {
  const blank = () =>
    facts({ probe: probe({ viewports: DEFAULT_BREAKPOINT_WIDTHS.map((w) => viewport(w, { rendered: false })) }) });

  it('answers N/A, not Yes, when the page was empty at every width', () => {
    for (const check of [breakpoints, expansion]) {
      const r = check(blank());
      expect(r.answer).toBe('N/A');
      expect(r.evidence).toContain('drew nothing visible');
    }
  });

  it('measures as before when the page drew something at some width', () => {
    const some = facts({
      probe: probe({
        viewports: DEFAULT_BREAKPOINT_WIDTHS.map((w, i) => viewport(w, { rendered: i > 0 })),
      }),
    });
    expect(breakpoints(some).answer).toBe('Yes');
    expect(expansion(some).answer).toBe('Yes');
  });

  it('names the HTTP status when the preview answered with an error page', () => {
    const limited = facts({
      probe: probe({ viewports: DEFAULT_BREAKPOINT_WIDTHS.map((w) => viewport(w, { rendered: false, status: 429 })) }),
    });
    expect(breakpoints(limited).answer).toBe('N/A');
    expect(breakpoints(limited).evidence).toContain('HTTP 429');
  });

  it('measures as before on probes made before the field existed', () => {
    expect(breakpoints(facts()).answer).toBe('Yes');
  });
});

describe('requestedWidths', () => {
  it('falls back to the default scale', () => {
    expect(requestedWidths()).toEqual([...DEFAULT_BREAKPOINT_WIDTHS]);
    expect(requestedWidths({})).toEqual([...DEFAULT_BREAKPOINT_WIDTHS]);
  });

  it('sorts and dedupes a configured scale', () => {
    expect(requestedWidths({ widths: [768, 320, 768] })).toEqual([320, 768]);
  });
});

describe('isPreviewUrl', () => {
  it('accepts http(s) URLs and rejects paths', () => {
    expect(isPreviewUrl('http://localhost:6006/iframe.html?id=button')).toBe(true);
    expect(isPreviewUrl('https://storybook.example.com/?path=/story/button')).toBe(true);
    expect(isPreviewUrl('src/Button/Button.stories.tsx')).toBe(false);
  });
});

describe('probeLivePages', () => {
  it('probes each unique URL once', async () => {
    const prober = vi.fn(async (url: string) => probe({ url })) as unknown as PageProber;
    const out = await probeLivePages(['http://a/1', 'http://a/1', 'http://a/2'], prober, [320]);
    expect(out.size).toBe(2);
    expect(prober).toHaveBeenCalledTimes(2);
  });

  // One broken preview must not cost every other component its score.
  it('keeps going when one preview fails, attaching the error to its URL', async () => {
    const prober: PageProber = async (url) => {
      if (url.endsWith('/bad')) throw new Error('net::ERR_ABORTED');
      return probe({ url });
    };
    const out = await probeLivePages(['http://a/bad', 'http://a/good'], prober, [320]);
    expect(out.get('http://a/bad')).toEqual({ error: 'net::ERR_ABORTED' });
    expect(out.get('http://a/good')).toHaveProperty('probe');
  });

  it('passes the configured widths through to the prober', async () => {
    const seen: number[][] = [];
    const prober: PageProber = async (url, widths) => {
      seen.push([...widths]);
      return probe({ url });
    };
    await probeLivePages(['http://a/1'], prober, [320, 1280]);
    expect(seen).toEqual([[320, 1280]]);
  });
});

describe('code.states (CO1)', () => {
  /**
   * The headline decision: a clean probe is never a Yes. Three of the nine
   * states this metric lists can be forced on a rendered element; the other
   * six need the component driven through its props, so "nothing missing in
   * what we could force" must not read as "all necessary states present".
   */
  it('answers N/A, not Yes, when every measurable state is visible', () => {
    const r = states(facts());
    expect(r.answer).toBe('N/A');
    expect(r.evidence).toContain('hover and pressed are visible on all 1 control(s)');
    expect(r.evidence).toContain('loading, selected, active, error, disabled');
  });

  it('answers No when a control looks identical on hover', () => {
    const r = states(
      facts({
        probe: probe({
          interactiveCount: 2,
          states: [state(), state({ name: 'Cancel', hover: false })],
        }),
      }),
    );
    expect(r.answer).toBe('No');
    expect(r.evidence).toContain('1 of 2 control(s) look identical on hover');
    expect(r.evidence).toContain('"Cancel"');
  });

  it('answers No when a control looks identical while pressed', () => {
    const r = states(facts({ probe: probe({ states: [state({ pressed: false })] }) }));
    expect(r.answer).toBe('No');
    expect(r.evidence).toContain('identical while pressed');
  });

  /** Hover is the worse absence, so it is the one reported. */
  it('reports the missing hover state ahead of the missing pressed state', () => {
    const r = states(
      facts({ probe: probe({ states: [state({ hover: false, pressed: false })] }) }),
    );
    expect(r.evidence).toContain('identical on hover');
    expect(r.evidence).not.toContain('pressed');
  });

  it('answers No when a probed element shows no focus state', () => {
    const r = states(facts({ probe: probe({ states: [state({ focus: false })] }) }));
    expect(r.answer).toBe('No');
    expect(r.evidence).toContain('no focus state (WCAG 2.4.7)');
  });

  /** Unreachable is CO3's finding. Charging CO1 for it too would double-bill. */
  it('does not fail an element the Tab walk never reached', () => {
    const r = states(facts({ probe: probe({ states: [state({ focus: null })] }) }));
    expect(r.answer).toBe('N/A');
    expect(r.evidence).not.toContain('focus');
  });

  /**
   * A native text box has no hover style and does not need one — the platform
   * styles it and it signals by focusing. Judging it on hover would report a
   * No on every form in the system.
   */
  it('judges native form fields on focus alone', () => {
    const r = states(
      facts({
        probe: probe({
          states: [state({ tag: 'input', name: '', hover: false, pressed: false, formField: true })],
        }),
      }),
    );
    expect(r.answer).toBe('N/A');
    expect(r.evidence).toContain('native form fields, judged on focus alone');
  });

  it('still fails a form field with no focus state', () => {
    const r = states(
      facts({
        probe: probe({
          states: [state({ tag: 'input', hover: false, pressed: false, formField: true, focus: false })],
        }),
      }),
    );
    expect(r.answer).toBe('No');
    expect(r.evidence).toContain('no focus state');
  });

  it('answers N/A when the renderer could not force pseudo-states', () => {
    const r = states(facts({ probe: probe({ states: null }) }));
    expect(r.answer).toBe('N/A');
    expect(r.evidence).toContain('could not force :hover / :active');
  });

  it('answers N/A when the preview renders nothing interactive', () => {
    const r = states(facts({ probe: probe({ interactiveCount: 0, states: [] }) }));
    expect(r.answer).toBe('N/A');
    expect(r.evidence).toContain('no interactive elements');
  });

  it('answers N/A when there are interactive elements but none could be measured', () => {
    const r = states(facts({ probe: probe({ interactiveCount: 3, states: [] }) }));
    expect(r.answer).toBe('N/A');
    expect(r.evidence).toContain('none of the 3 interactive element(s)');
  });

  it('answers N/A with the reason when there is no probe at all', () => {
    expect(states(facts({ probe: null, absence: 'unmapped' })).answer).toBe('N/A');
    expect(states(facts({ probe: null, absence: 'no-prober' })).evidence).toContain('playwright');
    expect(
      states(facts({ probe: null, absence: 'unreachable', absenceDetail: 'net::ERR' })).evidence,
    ).toContain('net::ERR');
  });

  /**
   * The flag that keeps CO1 in the to-answer list: every N/A this check can
   * return means "could not settle", except the one for a preview with
   * nothing interactive in it, which is settled.
   */
  it('marks its unsettled answers as still needing a human', () => {
    expect(states(facts()).needsHuman).toBe(true);
    expect(states(facts({ probe: probe({ states: null }) })).needsHuman).toBe(true);
    expect(states(facts({ probe: probe({ interactiveCount: 3, states: [] }) })).needsHuman).toBe(
      true,
    );
    expect(states(facts({ probe: null, absence: 'unmapped' })).needsHuman).toBe(true);
    // A settled N/A and a finding are both the machine's to keep.
    expect(
      states(facts({ probe: probe({ interactiveCount: 0, states: [] }) })).needsHuman,
    ).toBeUndefined();
    expect(
      states(facts({ probe: probe({ states: [state({ hover: false })] }) })).needsHuman,
    ).toBeUndefined();
  });

  it('caps the elements it names in the evidence', () => {
    const many = Array.from({ length: 9 }, (_, i) => state({ name: `B${i}`, hover: false }));
    const r = states(facts({ probe: probe({ interactiveCount: 9, states: many }) }));
    expect(r.evidence).toContain('9 of 9');
    expect(r.evidence).toContain('"B4"');
    expect(r.evidence).not.toContain('"B5"');
  });
});

describe('code.screenreader (CO4)', () => {
  // The headline claim: this check can prove a component is NOT
  // screen-reader accessible, and cannot prove it is.
  it('never answers Yes on the virtual driver, even on a flawless read', () => {
    const r = screenreader(
      facts({
        probe: probe({
          interactiveCount: 3,
          screenReader: reader({
            stops: [
              heard(),
              heard({ tag: 'a', phrase: 'link, Docs', spokenRole: 'link', name: 'Docs' }),
              heard({
                tag: 'input',
                phrase: 'checkbox, Subscribe, not checked',
                spokenRole: 'checkbox',
                name: 'Subscribe',
                spokenState: true,
                expectsState: true,
              }),
            ],
          }),
        }),
      }),
    );
    expect(r.answer).toBe('N/A');
    expect(r.needsHuman).toBe(true);
    expect(r.evidence).toContain('found a role and a name');
    expect(r.evidence).toContain('needs real assistive technology');
  });

  it('answers No for an interactive element with no accessible name', () => {
    const r = screenreader(
      facts({
        probe: probe({
          interactiveCount: 2,
          screenReader: reader({
            stops: [heard(), heard({ phrase: 'button', name: '' })],
          }),
        }),
      }),
    );
    expect(r.answer).toBe('No');
    expect(r.evidence).toContain('no accessible name');
    expect(r.evidence).toContain('announced "button"');
  });

  // A focusable div sounds exactly like a paragraph.
  it('answers No for interaction wired to an element with no role', () => {
    const r = screenreader(
      facts({
        probe: probe({
          screenReader: reader({
            stops: [
              heard({ tag: 'div', phrase: 'Click me', spokenRole: null, name: 'Click me' }),
            ],
          }),
        }),
      }),
    );
    expect(r.answer).toBe('No');
    expect(r.evidence).toContain('announced with no role');
  });

  // The real shape of this failure, measured against the reader: an author
  // declares a state on a role that cannot carry one, and the reader drops it
  // silently. `<a href aria-pressed="true">` announces `link, More` — a
  // toggle whose user cannot hear whether it is on.
  it('answers No when a declared state never reaches the reader', () => {
    const r = screenreader(
      facts({
        probe: probe({
          screenReader: reader({
            stops: [
              heard({
                tag: 'a',
                phrase: 'link, More',
                spokenRole: 'link',
                name: 'More',
                spokenState: false,
                expectsState: true,
              }),
            ],
          }),
        }),
      }),
    );
    expect(r.answer).toBe('No');
    expect(r.evidence).toContain('declare a state the screen reader never announces');
  });

  // A plain button has no state, so silence about its state is correct.
  it('does not charge a stateless role for announcing no state', () => {
    expect(screenreader(facts()).answer).toBe('N/A');
  });

  // Verdict order: an unnamed control costs more than a missing state.
  it('reports the unnamed control ahead of the missing state', () => {
    const r = screenreader(
      facts({
        probe: probe({
          interactiveCount: 2,
          screenReader: reader({
            stops: [
              heard({ phrase: 'button', name: '' }),
              heard({
                tag: 'a',
                phrase: 'link, More',
                spokenRole: 'link',
                name: 'More',
                expectsState: true,
              }),
            ],
          }),
        }),
      }),
    );
    expect(r.evidence).toContain('no accessible name');
  });

  it('answers N/A with an install hint when no reader is installed', () => {
    const r = screenreader(facts({ probe: probe({ screenReader: null }) }));
    expect(r.answer).toBe('N/A');
    expect(r.evidence).toContain('@guidepup/virtual-screen-reader');
    expect(r.needsHuman).toBe(true);
  });

  it('answers N/A with no preview URL, never No', () => {
    const r = screenreader(facts({ probe: null, absence: null }));
    expect(r.answer).toBe('N/A');
    expect(r.evidence).toContain('no preview URL');
    expect(r.needsHuman).toBe(true);
  });

  it('answers a settled N/A when the preview renders nothing interactive', () => {
    const r = screenreader(
      facts({ probe: probe({ interactiveCount: 0, screenReader: reader({ stops: [] }) }) }),
    );
    expect(r.answer).toBe('N/A');
    expect(r.evidence).toContain('nothing for a screen reader to operate');
    // Settled, so unlike the others this one does not go on the human's list.
    expect(r.needsHuman).toBeUndefined();
  });

  it('answers N/A when the reader ran but announced none of the controls', () => {
    const r = screenreader(
      facts({ probe: probe({ interactiveCount: 2, screenReader: reader({ stops: [] }) }) }),
    );
    expect(r.answer).toBe('N/A');
    expect(r.evidence).toContain('announced none');
    expect(r.needsHuman).toBe(true);
  });

  // aria-hidden over a reachable control is reported, not scored: hiding a
  // duplicate from the AT is sometimes right, and this check cannot tell.
  it('reports elements the reader never announced without scoring them', () => {
    const r = screenreader(
      facts({
        probe: probe({
          interactiveCount: 2,
          screenReader: reader({ silent: ['<div[role=button]> "Close"'] }),
        }),
      }),
    );
    expect(r.answer).toBe('N/A');
    expect(r.evidence).toContain('never announced');
    expect(r.evidence).toContain('Close');
  });
});

describe('toClassicScript', () => {
  // The bundle is ESM and `virtual` is an export NAME, not a binding, so
  // appending `window.x = virtual` to it is a ReferenceError. The export
  // statement has to become an assignment.
  it('rewrites the trailing ESM export into a window assignment', () => {
    const out = toClassicScript('const a=1,b=2;export{a as Virtual,b as virtual};', '__x');
    expect(out).toBe('const a=1,b=2;window["__x"]={"Virtual":a,"virtual":b};');
  });

  it('keeps an export with no alias under its own name', () => {
    expect(toClassicScript('const virtual=1;export{virtual};', '__x')).toBe(
      'const virtual=1;window["__x"]={"virtual":virtual};',
    );
  });

  // A future bundle that emits something else must degrade to "we could not
  // look", never to a wrong answer.
  it('returns null when there is no export statement to rewrite', () => {
    expect(toClassicScript('const a = 1;', '__x')).toBeNull();
  });
});

/**
 * Every phrase here came out of `@guidepup/virtual-screen-reader` driven
 * against a real page in a real browser, not from a specification. Two of the
 * rules below were wrong in an earlier draft and were corrected against these
 * strings, so they are the regression tests for both mistakes.
 */
describe('parseAnnouncement', () => {
  function reading(over: Partial<ReaderReading> = {}): ReaderReading {
    return {
      tag: 'button',
      role: null,
      phrase: 'button, Save changes',
      itemText: 'Save changes',
      declaresState: false,
      ...over,
    };
  }

  it('splits a plain announcement into role and name', () => {
    const s = parseAnnouncement(reading());
    expect(s.spokenRole).toBe('button');
    expect(s.name).toBe('Save changes');
    expect(s.spokenState).toBe(false);
  });

  it('reports an empty name when the reader announced only a role', () => {
    const s = parseAnnouncement(reading({ phrase: 'button', itemText: '' }));
    expect(s.spokenRole).toBe('button');
    expect(s.name).toBe('');
  });

  // The first mistake. Testing segment 0 against a list of ARIA role names
  // read the NAME as the role on every control labelled with a role word,
  // so a perfectly good button reported as roled-but-unnamed.
  it.each(['Menu', 'Search', 'Link', 'Table', 'Note', 'Status', 'Dialog'])(
    'keeps the name of a button labelled "%s" out of the role',
    (label) => {
      const s = parseAnnouncement(
        reading({ phrase: `button, ${label}`, itemText: label }),
      );
      expect(s.spokenRole).toBe('button');
      expect(s.name).toBe(label);
    },
  );

  // The other half of the same mistake: a focusable div announces as nothing
  // but its text, and reading that text as a role hid the real finding.
  it('reports no role when the phrase is nothing but the name', () => {
    const s = parseAnnouncement(
      reading({ tag: 'div', phrase: 'Click me', itemText: 'Click me' }),
    );
    expect(s.spokenRole).toBeNull();
    expect(s.name).toBe('Click me');
  });

  it('reports no role for a focusable div whose text is a role word', () => {
    const s = parseAnnouncement(reading({ tag: 'div', phrase: 'Menu', itemText: 'Menu' }));
    expect(s.spokenRole).toBeNull();
    expect(s.name).toBe('Menu');
  });

  it('counts a state the reader announced', () => {
    const s = parseAnnouncement(
      reading({ phrase: 'button, Menu, not expanded', itemText: 'Menu', declaresState: true }),
    );
    expect(s.spokenState).toBe(true);
    expect(s.expectsState).toBe(true);
  });

  // The second mistake: a hand-written list of state words had "collapsed"
  // but not "not expanded", which is what the reader actually says — so a
  // correctly built disclosure button reported its state as missing.
  it.each([
    ['button, Menu, not expanded', 'Menu'],
    ['button, Bold, pressed', 'Bold'],
    ['button, Bold, not pressed', 'Bold'],
    ['checkbox, Subscribe, not checked', 'Subscribe'],
    ['switch, Dark mode, checked', 'Dark mode'],
    ['tab, Overview, not selected, position 1, set size 1', 'Overview'],
    ['radio, One, not checked, position 1, set size 1', 'One'],
  ])('hears the state in %j', (phrase, itemText) => {
    expect(parseAnnouncement(reading({ phrase, itemText })).spokenState).toBe(true);
  });

  // Position and relationship information is not a state. Counting it as one
  // would make every list item and heading look like it announced a state.
  it.each([
    ['heading, Title, level 2', 'Title'],
    ['listitem, level 1, position 1, set size 1', ''],
    ['link, More', 'More'],
    ['button, Toggle', 'Toggle'],
    ['image, Logo', 'Logo'],
  ])('hears no state in %j', (phrase, itemText) => {
    expect(parseAnnouncement(reading({ phrase, itemText })).spokenState).toBe(false);
  });

  // `has popup listbox` is structure, but `not expanded` beside it is a
  // state — so the structure filter must not swallow the whole tail.
  it('hears the state past a structural segment', () => {
    const s = parseAnnouncement(
      reading({ phrase: 'combobox, has popup listbox, not expanded', itemText: '' }),
    );
    expect(s.spokenRole).toBe('combobox');
    expect(s.name).toBe('');
    expect(s.spokenState).toBe(true);
  });

  // expectsState comes from the element's attributes, never from its role.
  // A `role="switch"` with no aria-checked is still announced "not checked" —
  // the reader supplies the implicit default — so keying off the role would
  // have found nothing while looking plausible.
  it('takes expectsState from the declared attribute, not the role', () => {
    expect(
      parseAnnouncement(
        reading({ role: 'switch', phrase: 'switch, Dark mode, not checked', itemText: 'Dark mode' }),
      ).expectsState,
    ).toBe(false);
    expect(parseAnnouncement(reading({ declaresState: true })).expectsState).toBe(true);
  });

  it('survives an empty announcement', () => {
    const s = parseAnnouncement(reading({ phrase: '', itemText: '' }));
    expect(s.spokenRole).toBeNull();
    expect(s.name).toBe('');
    expect(s.spokenState).toBe(false);
  });
});

describe('code.text-expansion (CO10)', () => {
  // The first live check with a genuine Yes, and the one that makes it
  // defensible: "does this hold at +40% text" is an objective question with
  // an observable answer, unlike CO1's or CO4's.
  it('answers Yes when every width holds under expansion', () => {
    const r = expansion(facts());
    expect(r.answer).toBe('Yes');
    expect(r.evidence).toContain('expanded by ~40%');
    expect(r.evidence).toContain('42 character(s)');
  });

  it('answers No when the expanded text pushes the viewport sideways', () => {
    const r = expansion(
      facts({
        probe: probe({
          expansion: [stressed(320, { viewportOverflow: true, overflowBy: 48 }), stressed(768)],
        }),
      }),
    );
    expect(r.answer).toBe('No');
    expect(r.evidence).toContain('overflows the viewport at 1 of 2 width(s)');
    expect(r.evidence).toContain('320px: overflows by 48px');
  });

  it('answers No when content spills out of its container', () => {
    const r = expansion(
      facts({ probe: probe({ expansion: [stressed(320, { spilling: ['div.label'] })] }) }),
    );
    expect(r.answer).toBe('No');
    expect(r.evidence).toContain('spills out of its container');
    expect(r.evidence).toContain('div.label');
  });

  it('answers No when text is cut off with no declared limit', () => {
    const r = expansion(
      facts({ probe: probe({ expansion: [stressed(320, { clipped: ['span.title'] })] }) }),
    );
    expect(r.answer).toBe('No');
    expect(r.evidence).toContain('cut off with no declared limit');
    expect(r.evidence).toContain('span.title');
  });

  // Verdict order: pushing the viewport sideways breaks the page around the
  // component, which is more than losing a few words inside it.
  it('reports the viewport overflow ahead of the clipping', () => {
    const r = expansion(
      facts({
        probe: probe({
          expansion: [
            stressed(320, { viewportOverflow: true, overflowBy: 20, clipped: ['span'] }),
          ],
        }),
      }),
    );
    expect(r.evidence).toContain('overflows the viewport');
  });

  // A component with no text cannot have a text-expansion failure, and this
  // is settled rather than unlooked-at — so it does not go on a human's list.
  it('answers a settled N/A when the preview renders no text', () => {
    const r = expansion(
      facts({ probe: probe({ expansion: [stressed(320, { textNodes: 0, chars: 0 })] }) }),
    );
    expect(r.answer).toBe('N/A');
    expect(r.evidence).toContain('renders no text');
    expect(r.needsHuman).toBeUndefined();
  });

  it('answers N/A when the page could not be stressed at all', () => {
    const r = expansion(facts({ probe: probe({ expansion: null }) }));
    expect(r.answer).toBe('N/A');
    expect(r.evidence).toContain('could not be re-rendered');
  });

  it('answers N/A with no preview URL, never No', () => {
    const r = expansion(facts({ probe: null, absence: null }));
    expect(r.answer).toBe('N/A');
    expect(r.evidence).toContain('no preview URL');
  });

  it('answers N/A when no width was probed', () => {
    const r = expansion(facts({ probe: probe({ expansion: [] }) }));
    expect(r.answer).toBe('N/A');
    expect(r.evidence).toContain('not probed at any width');
  });

  // A width whose text did not expand is still a width that was measured, so
  // a component that is mostly text and partly not still gets an answer.
  it('answers Yes when only some widths had text to expand', () => {
    const r = expansion(
      facts({
        probe: probe({ expansion: [stressed(320), stressed(768, { textNodes: 0, chars: 0 })] }),
      }),
    );
    expect(r.answer).toBe('Yes');
  });

  it('expands by the English-to-German figure, not an invented one', () => {
    expect(TEXT_EXPANSION_RATIO).toBeCloseTo(0.4);
  });
});

describe('code.contrast (CO13)', () => {
  // Contrast is one of very few accessibility claims with a real Yes: a
  // computed ratio against a threshold is arithmetic, not judgment.
  it('answers Yes when every text element meets AA', () => {
    const r = contrast(facts());
    expect(r.answer).toBe('Yes');
    expect(r.evidence).toContain('meet the WCAG AA contrast ratio');
  });

  it('answers No when a text element fails the ratio, carrying the number', () => {
    const r = contrast(
      facts({
        probe: probe({
          contrast: contrastProbe({
            findings: [
              measured(),
              measured({
                tag: 'button',
                passes: false,
                message:
                  'Text contrast of 1.61 with its background is less than the WCAG AA minimum ' +
                  'requirements for text of size 14px and weight of 400',
              }),
            ],
          }),
        }),
      }),
    );
    expect(r.answer).toBe('No');
    expect(r.evidence).toContain('1 of 2 text element(s) fail');
    expect(r.evidence).toContain('1.61');
  });

  // The engine declines to commit where the effective background is not
  // determinable — text over an image, a shadow, the same colour both ways.
  // "All text meets AA" is then not established, so neither is a Yes.
  it('answers N/A when some backgrounds could not be determined', () => {
    const r = contrast(
      facts({
        probe: probe({
          contrast: contrastProbe({
            findings: [
              measured(),
              measured({
                resolved: false,
                passes: false,
                message: 'Verify the contrast ratio of the text with shadow meets the WCAG AA minimum',
              }),
            ],
          }),
        }),
      }),
    );
    expect(r.answer).toBe('N/A');
    expect(r.evidence).toContain('could not be determined');
    expect(r.needsHuman).toBe(true);
  });

  // A real failure outranks an unmeasurable element: the No is a finding and
  // the N/A is the absence of one.
  it('reports a real failure ahead of an unmeasurable element', () => {
    const r = contrast(
      facts({
        probe: probe({
          contrast: contrastProbe({
            findings: [
              measured({ resolved: false, passes: false }),
              measured({ passes: false, message: 'Text contrast of 1.92' }),
            ],
          }),
        }),
      }),
    );
    expect(r.answer).toBe('No');
  });

  it('answers a settled N/A when the preview renders no text', () => {
    const r = contrast(facts({ probe: probe({ contrast: contrastProbe({ findings: [] }) }) }));
    expect(r.answer).toBe('N/A');
    expect(r.evidence).toContain('renders no text');
    expect(r.needsHuman).toBeUndefined();
  });

  it('answers N/A with an install hint when no engine is installed', () => {
    const r = contrast(facts({ probe: probe({ contrast: null }) }));
    expect(r.answer).toBe('N/A');
    expect(r.evidence).toContain('accessibility-checker-engine');
    expect(r.needsHuman).toBe(true);
  });

  it('answers N/A with no preview URL, never No', () => {
    const r = contrast(facts({ probe: null, absence: null }));
    expect(r.answer).toBe('N/A');
    expect(r.evidence).toContain('no preview URL');
  });

  it('names the engine in its install hint', () => {
    expect(CONTRAST_INSTALL_HINT).toContain('accessibility-checker-engine');
  });
});

/**
 * #33: real assistive technology as a second driver behind the SAME check id.
 * Two checks scoring one claim is the duplication #29 spent its time
 * unwinding, so there is one `code.screenreader` and two ways to answer it.
 *
 * None of this could be exercised against real assistive technology: it needs
 * macOS, Windows, or a Linux desktop session with AT-SPI, and the work was
 * done on a headless Linux container. What IS covered is everything around
 * the driver — the platform gate, the fall-back, the messages and the verdict
 * — and the one thing measured directly on this machine is that `detect()`
 * can return true where `start()` then fails, which is why the gate checks
 * both.
 */
describe('code.screenreader drivers (CO4, #33)', () => {
  function corroborated(verifiedBy: 'voiceover' | 'nvda' | 'orca'): LiveFacts {
    return facts({
      probe: probe({
        interactiveCount: 2,
        screenReader: reader({
          verifiedBy,
          stops: [
            heard(),
            heard({ tag: 'a', phrase: 'link, Docs', spokenRole: 'link', name: 'Docs' }),
          ],
        }),
      }),
    });
  }

  // The only path to a Yes in this whole check.
  it.each(['voiceover', 'nvda', 'orca'] as const)(
    'answers Yes once %s has walked the same page',
    (verifiedBy) => {
      const r = screenreader(corroborated(verifiedBy));
      expect(r.answer).toBe('Yes');
      expect(r.needsHuman).toBeUndefined();
    },
  );

  it('names the real reader that earned the Yes', () => {
    expect(screenreader(corroborated('nvda')).evidence).toContain('NVDA');
    expect(screenreader(corroborated('voiceover')).evidence).toContain('VoiceOver');
    expect(screenreader(corroborated('orca')).evidence).toContain('Orca');
  });

  // Corroboration raises the ceiling on the clean case. It excuses nothing:
  // the findings still come from the virtual reader and still outrank it.
  it('still answers No when a finding stands, however it was corroborated', () => {
    const r = screenreader(
      facts({
        probe: probe({
          screenReader: reader({
            verifiedBy: 'nvda',
            stops: [heard({ phrase: 'button', name: '' })],
          }),
        }),
      }),
    );
    expect(r.answer).toBe('No');
    expect(r.evidence).toContain('no accessible name');
  });

  // Asking for real AT where there is none must not cost the metric.
  it('falls back to the virtual reader and says why', () => {
    const r = screenreader(
      facts({
        probe: probe({
          screenReader: reader({
            fallbackReason: 'orca would not start: Orca is not installed',
          }),
        }),
      }),
    );
    expect(r.answer).toBe('N/A');
    expect(r.evidence).toContain('a real screen reader was asked for and');
    expect(r.evidence).toContain('Orca is not installed');
    expect(r.needsHuman).toBe(true);
  });

  it('says nothing about a fallback when none was asked for', () => {
    expect(screenreader(facts()).evidence).not.toContain('was asked for');
  });

  it('lists exactly the real readers as real', () => {
    expect([...REAL_SCREEN_READERS].sort()).toEqual(['nvda', 'orca', 'voiceover']);
    expect(REAL_SCREEN_READERS).not.toContain('virtual');
  });
});

describe('requestedDriver', () => {
  it('defaults to the virtual reader, which runs anywhere', () => {
    expect(requestedDriver()).toBe('virtual');
    expect(requestedDriver({})).toBe('virtual');
  });

  it('takes "real" when a norm asks for it', () => {
    expect(requestedDriver({ driver: 'real' })).toBe('real');
  });

  // Config validation rejects anything else, so this is the belt to that
  // brace: an unexpected value must not silently mean "real".
  it('treats anything else as virtual', () => {
    expect(requestedDriver({ driver: 'nvda' })).toBe('virtual');
    expect(requestedDriver({ driver: 7 })).toBe('virtual');
  });

  it('offers exactly two choices, neither of them a reader name', () => {
    expect(SCREEN_READER_DRIVERS).toEqual(['virtual', 'real']);
  });
});
