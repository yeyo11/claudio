// tsx compiles test files with the classic runtime; this one renders JSX like the app does
/** @jsxRuntime automatic */
import assert from 'node:assert/strict';
import test from 'node:test';
import type { MyDevicesSettings, OwnDevicesWakePolicy } from '@claudio/shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { TooltipProvider } from '@claudio/ui/components/controls/Tooltip';
import { ConfirmProvider } from '@claudio/ui/components/Dialog';
import i18n, { setLanguage } from '../src/i18n';
import { myDevicesSettingsKeys } from '../src/lib/api/my-devices-settings';
import {
  intervalChange,
  keepsEverything,
  MyDevicesCard,
  retentionDrops,
  retentionAsks,
  retentionNotice,
  settingsChange,
  rowLeft,
  rowSettled,
  rowShown,
  shownValue,
  SUGGESTED,
  switchValue,
  wakeRows,
} from '../src/pages/me/MyDevicesCard';

// The My devices card on the Tú page (plan docs/plans/my-devices-channel.md §6.3, W4c): every limit off
// by default with the rule said in words, waking on, a limit switched on saving its suggestion and off
// saving null, and a retention that drops history saying what goes before it applies.

const OFF: MyDevicesSettings = {
  retention: { maxAgeDays: null, maxOpsPerScope: null, maxScopes: null },
  limits: { postsPerHour: null, messagesPerHour: null, topicClaims: null },
};
const WAKE: OwnDevicesWakePolicy = { mode: 'wake', dailyCap: null, minIntervalMs: null, allowBypass: false };

async function render(lang: 'en' | 'es', settings: MyDevicesSettings = OFF, wake: OwnDevicesWakePolicy = WAKE): Promise<string> {
  setLanguage(lang);
  await i18n.changeLanguage(lang);
  const client = new QueryClient();
  client.setQueryData(myDevicesSettingsKeys.settings, settings);
  client.setQueryData(myDevicesSettingsKeys.wake, wake);
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <TooltipProvider>
        <ConfirmProvider>
          <MyDevicesCard />
        </ConfirmProvider>
      </TooltipProvider>
    </QueryClientProvider>,
  );
}

/** The switches the card draws, in order: checked or not */
const switches = (html: string): boolean[] => [...html.matchAll(/role="switch" aria-checked="(true|false)"/g)].map((m) => m[1] === 'true');

for (const lang of ['en', 'es'] as const) {
  test(`in ${lang}, every limit on the person's own agents is off by default, waking is on, and the copy states the rule`, async () => {
    const html = await render(lang);
    assert.ok(html.includes(lang === 'en' ? 'Your own agents have no limit unless you turn one on.' : 'Tus propios agentes no tienen límite salvo que actives uno.'));
    assert.ok(html.includes(lang === 'en' ? 'Keep everything: the history stays until you clear it.' : 'Guardar todo: el historial se conserva hasta que lo borres.'));
    // Waking, its two budgets, three retentions and three agent limits
    assert.deepEqual(switches(html), [true, false, false, false, false, false, false, false, false], 'only waking is on');
    assert.equal(html.match(/class="me-md-number is-off"/g)?.length, 8, 'a limit that is off keeps its number\'s room, hidden');
    assert.ok(!html.includes('class="me-md-number"'), 'and shows none');
    const words =
      lang === 'en'
        ? ['Limit wakes a day', 'Wait between two wakes of one chat', 'Keep 30 days', 'Keep 20,000 posts per repository', 'Keep 256 repositories', 'Posts per hour per chat', 'Messages per hour per chat', 'Live topic claims']
        : ['Limitar los despertares al día', 'Esperar entre dos despertares de un chat', 'Guardar 30 días', 'Guardar 20.000 publicaciones por repositorio', 'Guardar 256 repositorios', 'Publicaciones por hora y chat', 'Mensajes por hora y chat', 'Reservas de tema activas'];
    for (const word of words) assert.ok(html.includes(word), `${lang}: ${word}`);
  });
}

test('a limit switched on shows its number and its stored value, and "Keep everything" goes', async () => {
  const html = await render('en', { ...OFF, retention: { ...OFF.retention, maxAgeDays: 7 }, limits: { ...OFF.limits, postsPerHour: 120 } }, { ...WAKE, dailyCap: 50 });
  assert.ok(html.includes('Keep 7 days'));
  assert.ok(html.includes('<span class="is-off">Keep everything') && html.includes('<span>Trimmed on this device as set below'), 'the same line, in other words; the other sentence keeps its room, hidden');
  assert.equal(html.match(/class="me-md-number"/g)?.length, 3, 'one number shown for each limit that is on');
  assert.deepEqual(switches(html), [true, true, false, true, false, false, true, false, false]);
});

test('waking switched off hides its budgets', async () => {
  const html = await render('en', OFF, { ...WAKE, mode: 'off' });
  assert.deepEqual(switches(html).slice(0, 1), [false]);
  assert.ok(!html.includes('Limit wakes a day'));
  assert.ok(!html.includes('me-my-devices-wake-budgets'), 'found off, they take no room');
});

// The layout question the previous run left: hidden without a jump under the pointer
test('waking switched off on the card hides its budgets but keeps their room until the card is left', async () => {
  assert.equal(wakeRows('wake', false), 'shown');
  assert.equal(wakeRows('wake', true), 'shown', 'switched on again, they are back');
  assert.equal(wakeRows('off', true), 'kept', 'switched off here: hidden, their room kept');
  assert.equal(wakeRows('off', false), 'gone', 'found off: no room');
  const css = readFileSync(new URL('../src/styles/me.css', import.meta.url), 'utf8');
  assert.match(css, /\.me-md-rows\.is-off \{\s*visibility: hidden;/, 'kept rows are not seen, focusable or read');
  const html = await render('en');
  assert.ok(html.includes('data-rows="shown"'));
});

test('switching a limit on saves the suggested value, and off saves null', () => {
  assert.equal(shownValue(null, SUGGESTED.maxAgeDays), 30, 'off, the suggestion stands by');
  assert.equal(switchValue(true, shownValue(null, SUGGESTED.postsPerHour), SUGGESTED.postsPerHour), 120);
  assert.equal(switchValue(true, undefined, SUGGESTED.messagesPerHour), 60, 'an emptied field saves the suggestion');
  assert.equal(switchValue(false, 120, SUGGESTED.postsPerHour), null);
  assert.deepEqual(settingsChange('limits', 'topicClaims', switchValue(true, undefined, SUGGESTED.topicClaims)), { limits: { topicClaims: 256 } });
  assert.deepEqual(settingsChange('retention', 'maxOpsPerScope', null), { retention: { maxOpsPerScope: null } });
  assert.deepEqual(intervalChange(SUGGESTED.intervalMinutes), { minIntervalMs: 120_000 });
  assert.deepEqual(intervalChange(null), { minIntervalMs: null });
  assert.equal(SUGGESTED.dailyCap, 50);
  assert.ok(keepsEverything(OFF));
});

test('a retention that would drop history says what goes before it applies; loosening one asks nothing', async () => {
  assert.ok(retentionDrops(null, 30), 'switching it on');
  assert.ok(retentionDrops(30, 7), 'tightening it');
  assert.ok(!retentionDrops(7, 30), 'loosening it drops nothing');
  assert.ok(!retentionDrops(30, null), 'switching it off drops nothing');
  setLanguage('en');
  await i18n.changeLanguage('en');
  const en = i18n.getFixedT('en', 'me');
  assert.equal(
    retentionNotice(en, 'maxAgeDays', 30),
    'On this device, everything in My devices older than 30 days is dropped now, in every repository, and from then on as it ages. Your other devices keep their copy.',
  );
  assert.ok(retentionNotice(en, 'maxOpsPerScope', 20_000).includes('newest 20,000'));
  assert.ok(retentionNotice(en, 'maxScopes', 256).includes('only the 256 repositories'));
  // The daemon's dry run counted what goes, before the person confirms (POST /me/my-devices/settings/preview)
  assert.ok(retentionNotice(en, 'maxOpsPerScope', 20_000, 1_234).startsWith('1,234 posts, replies and messages are deleted on this device now.'));
  assert.ok(retentionNotice(en, 'maxOpsPerScope', 20_000, 1).startsWith('1 post, reply or message is deleted on this device now.'));
  // A preview that counts nothing to delete asks nothing: the setting is saved at once (the UI review's R5)
  assert.equal(retentionAsks(0), false);
  assert.equal(retentionAsks(3), true);
  assert.equal(retentionAsks(null), true, 'a preview that failed still asks');
  const es = i18n.getFixedT('es', 'me');
  assert.ok(retentionNotice(es, 'maxAgeDays', 30).includes('con más de 30 días se borra ahora'));
  assert.match(retentionNotice(es, 'maxAgeDays', 30, 1_234), /^Se borran ahora en este dispositivo 1.234 publicaciones, respuestas y mensajes\./);
});

test('the card uses the tokens only, in both themes', () => {
  const css = readFileSync(new URL('../src/styles/me.css', import.meta.url), 'utf8');
  const block = css.slice(css.indexOf('/* ---------- My devices'));
  assert.ok(block.length > 0 && !/#[0-9a-f]{3,8}\b|rgb\(|\d+ms\b|border-radius:\s*\d/i.test(block));
});

// M5 of the web-and-tests review: a number typed and then refused at the confirmation (or whose save
// failed, or that another device changed meanwhile) must not stay on screen as if it were in force.
// web-2 of the final review: nor may it snap back to the old number while its save is in flight (the
// retention's preview, its confirmation, the PUT), which read as the edit undone. The draft outlives the
// blur until its save settles, and then goes, unless the person has typed another number meanwhile
test('a typed number stays on screen while its save is in flight, and the row shows what is in force once it settles', () => {
  const stored = 30;
  assert.equal(rowShown(null, stored, SUGGESTED.maxAgeDays), 30, 'not edited, it shows the stored value');
  assert.equal(rowShown(7, stored, SUGGESTED.maxAgeDays), 7, 'while typing, the draft');
  assert.equal(rowShown(undefined, stored, SUGGESTED.maxAgeDays), undefined, 'an emptied field stays empty while edited');
  const left = rowLeft(7, stored, SUGGESTED.maxAgeDays);
  assert.deepEqual(left, { save: 7, draft: 7 }, 'leaving asks to save the draft, and keeps it while the save is in flight');
  assert.equal(rowShown(left.draft, stored, SUGGESTED.maxAgeDays), 7, 'during the preview, the confirmation and the PUT, 7 is shown, not 30');
  const settled = rowSettled(left.draft, 7);
  assert.equal(settled, null, 'once the save settles the draft goes');
  assert.equal(rowShown(settled, stored, SUGGESTED.maxAgeDays), 30, 'Cancel at the confirmation, or a failed save: 30 is in force, 30 is shown');
  assert.equal(rowShown(settled, 14, SUGGESTED.maxAgeDays), 14, 'another device set 14: the row follows');
  assert.equal(rowShown(settled, 7, SUGGESTED.maxAgeDays), 7, 'saved: the stored 7 is shown');
  assert.equal(rowSettled(9, 7), 9, 'a number typed again while the first was saving is still being edited');
  assert.equal(rowSettled(undefined, 7), undefined, 'and so is a field emptied meanwhile');
  assert.deepEqual(rowLeft(null, stored, SUGGESTED.maxAgeDays), { save: null, draft: null }, 'left untouched, nothing is saved');
  assert.deepEqual(rowLeft(30, stored, SUGGESTED.maxAgeDays), { save: null, draft: null }, 'the same number is no change');
  assert.deepEqual(rowLeft(undefined, 14, SUGGESTED.maxAgeDays), { save: SUGGESTED.maxAgeDays, draft: SUGGESTED.maxAgeDays }, 'an emptied field saves the suggestion, and shows it while saving');
});
