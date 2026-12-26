import type { MyDevicesChat, MyDevicesDevice, MyDevicesFork, MyDevicesPresence } from '@claudio/shared';
import { CircleAlert, Hourglass, Tag } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { Tooltip } from '@claudio/ui/components/controls';
import { ICON_SM } from '@claudio/ui/components/icons';
import { DeviceMark } from '@claudio/ui/components/marks';
import { Spinner } from '@claudio/ui/components/Spinner';
import { formatNumber } from '@claudio/ui/lib/format';
import { chatWhere, orderDevices } from './model';

/*
 * The presence strip (plan §6.3): the person's devices with their chats open in this repository, live
 * ones first, each with its task, item or branch; the topic claims and who holds them; a catch-up in
 * progress. The ring spinner goes only on a chat whose turn runs now: it is the one thing here that is
 * live. A device that cannot take part is listed with why.
 */

function ChatLine({ chat, self }: { chat: MyDevicesChat; self: boolean }) {
  const { t } = useTranslation('myDevices');
  const where = chatWhere(chat);
  // A branch and an item's key are literals the machine reads; a task is named in words
  const mono = where !== null && where.kind !== 'task';
  const whereText = where ? (where.kind === 'task' ? t('strip.task', { task: where.value }) : where.value) : null;
  const state = chat.working ? t('strip.working') : chat.live ? t('strip.open') : t('strip.closed');
  // A title is the chat's first prompt, often cut: the whole of it is in the tooltip. The link stretches
  // over its row, so the target is the row's height and not one line of small text
  const title = self ? (
    <Tooltip content={whereText ? `${chat.title} · ${whereText}` : chat.title}>
      <Link to={`/chats/${encodeURIComponent(chat.chat)}`} className="md-chat-title">
        {chat.title}
      </Link>
    </Tooltip>
  ) : (
    <span className="md-chat-title" title={chat.title}>
      {chat.title}
    </span>
  );
  return (
    <li className={['md-chat', chat.working ? 'is-working' : '', !chat.live ? 'is-closed' : ''].filter(Boolean).join(' ')} data-testid="my-devices-chat">
      {chat.working ? <Spinner variant="ring" className="md-chat-ring" /> : <span className="md-chat-dot" aria-hidden />}
      {title}
      <span className="sr-only">{state}</span>
      {whereText && (
        <span className={mono ? 'md-chat-where mono' : 'md-chat-where'} title={whereText}>
          {whereText}
        </span>
      )}
    </li>
  );
}

function DeviceRow({ device }: { device: MyDevicesDevice }) {
  const { t } = useTranslation('myDevices');
  const old = device.takesPart === 'needs-update';
  const out = device.takesPart !== 'yes';
  const why = device.takesPart === 'off' ? t('strip.off') : old ? t('strip.needsUpdate') : null;
  return (
    <li className={['md-device-row', out ? 'is-out' : ''].filter(Boolean).join(' ')} data-testid="my-devices-device" data-takes-part={device.takesPart}>
      <div className="md-device-head">
        <DeviceMark device={device.device} name={device.name} size={20} />
        <span className="md-device-name">{device.name}</span>
        {device.self && <span className="muted">· {t('strip.thisDevice')}</span>}
      </div>
      {why ? (
        <p className={old ? 'md-device-why is-warn' : 'md-device-why muted'}>
          {old && <CircleAlert {...ICON_SM} aria-hidden />}
          {why}
        </p>
      ) : device.chats.length === 0 ? (
        <p className="md-device-why muted">{t('strip.noChats')}</p>
      ) : (
        <ul className="md-chats">
          {device.chats.map((chat) => (
            <ChatLine key={chat.chat} chat={chat} self={device.self} />
          ))}
        </ul>
      )}
    </li>
  );
}

export function Strip({
  presence,
  projectName,
  held = false,
  waitingWrites = 0,
  forks = [],
}: {
  presence: MyDevicesPresence;
  projectName: string;
  /** This device holds its writes until it caught up with another of the person's (the owner's ruling 4) */
  held?: boolean;
  waitingWrites?: number;
  /** Devices whose history forked in this repository: told, never silent */
  forks?: MyDevicesFork[];
}) {
  const { t } = useTranslation('myDevices');
  const devices = orderDevices(presence.devices);
  return (
    <section className="md-strip" aria-label={t('strip.label', { project: projectName })} data-testid="my-devices-strip">
      <ul className="md-devices">
        {devices.map((device) => (
          <DeviceRow key={device.device} device={device} />
        ))}
      </ul>
      {presence.claims.length > 0 && (
        <div className="md-claims" data-testid="my-devices-claims">
          <span className="md-claims-label">{t('strip.claims')}</span>
          <ul className="md-claim-list">
            {presence.claims.map((claim) => (
              <li key={claim.topic} className="md-claim">
                <Tag {...ICON_SM} aria-hidden />
                <span className="md-claim-body">
                  <span className="mono md-claim-topic">{claim.topic}</span>
                  <span className="muted">{claim.mine ? t('strip.claimMine') : t('strip.claimHeld', { device: claim.deviceName })}</span>
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
      {presence.catchingUp.map((c) => (
        <p key={c.device} className="md-catchup small" role="status" data-testid="my-devices-catchup">
          {t('strip.catchingUp', { device: c.deviceName, have: formatNumber(c.have), of: formatNumber(c.of) })}
        </p>
      ))}
      {forks.map((fork) => (
        <p key={fork.device} className="md-state small tone-bad" role="alert" data-testid="my-devices-fork">
          <CircleAlert {...ICON_SM} aria-hidden />
          <span>{fork.device === forkSelf(presence) ? t('strip.forkSelf') : fork.deviceName ? t('strip.fork', { device: fork.deviceName }) : t('strip.forkGone')}</span>
        </p>
      ))}
      {held && (
        <p className="md-state small tone-warn" role="status" data-testid="my-devices-held">
          <Hourglass {...ICON_SM} aria-hidden />
          <span>
            {t('strip.held')}
            {waitingWrites > 0 && ` ${t('strip.heldWaiting', { count: waitingWrites, n: formatNumber(waitingWrites) })}`}
          </span>
        </p>
      )}
    </section>
  );
}

/** This device's id in the strip, to word a fork of its own history as one */
function forkSelf(presence: MyDevicesPresence): string | null {
  return presence.devices.find((d) => d.self)?.device ?? null;
}
