import { useEffect, useState } from 'react'
import { Copy, Link2, Send } from 'lucide-react'
import { Button } from '@/components/ui/button'
import type { TelegramJoinLink, TelegramJoinResult } from '@/server/alerts/telegram-link'
import { checkTelegramJoinLinkFn, createTelegramJoinLinkFn } from '@/server/functions'

const POLL_MS = 3_000

type Connected = Extract<TelegramJoinResult, { state: 'connected' }>

const messageOf = (err: unknown) => (err instanceof Error ? err.message : 'That did not work.')

function CopyButton({ text, label }: { readonly text: string; readonly label: string }) {
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle')
  return (
    <Button
      type="button"
      size="sm"
      variant="outline"
      onClick={() =>
        navigator.clipboard.writeText(text).then(
          () => setState('copied'),
          () => setState('failed'),
        )
      }
    >
      <Copy className="h-3.5 w-3.5" />
      <span role="status">
        {state === 'copied' ? 'Copied' : state === 'failed' ? 'Copy it by hand' : label}
      </span>
    </Button>
  )
}

/** Makes a one-time link and waits until somebody opens it, which reveals the chat ID. */
export function TelegramJoin({
  onConnected,
}: {
  readonly onConnected: (chat: Connected) => void
}) {
  const [link, setLink] = useState<TelegramJoinLink | null>(null)
  const [expired, setExpired] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!link) return
    let stopped = false
    let timer: ReturnType<typeof setTimeout>
    async function poll(code: string) {
      try {
        const result = await checkTelegramJoinLinkFn({ data: { code } })
        if (stopped) return
        setError(null)
        if (result.state !== 'waiting') {
          setLink(null)
          if (result.state === 'connected') onConnected(result)
          else setExpired(true)
          return
        }
      } catch (err) {
        if (stopped) return
        setError(messageOf(err))
      }
      timer = setTimeout(() => void poll(code), POLL_MS)
    }
    timer = setTimeout(() => void poll(link.code), POLL_MS)
    return () => {
      stopped = true
      clearTimeout(timer)
    }
  }, [link])

  async function makeLink() {
    setBusy(true)
    setError(null)
    setExpired(false)
    try {
      setLink(await createTelegramJoinLinkFn())
    } catch (err) {
      setError(messageOf(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="space-y-2 text-xs">
      {!link && (
        <Button type="button" size="sm" variant="outline" disabled={busy} onClick={makeLink}>
          <Link2 className="h-3.5 w-3.5" />
          Make a join link
        </Button>
      )}
      {link && (
        <div className="space-y-2.5 rounded-lg border p-3">
          <div className="space-y-1.5">
            <p>
              <strong>One person:</strong> open this link on the device with Telegram, or send it to
              them. Then press <strong>Start</strong> in the chat with @{link.botUsername}.
            </p>
            <p className="select-all break-all font-mono">{link.personUrl}</p>
            <div className="flex flex-wrap gap-1">
              <Button type="button" size="sm" variant="outline" asChild>
                <a href={link.personUrl} target="_blank" rel="noreferrer">
                  <Send className="h-3.5 w-3.5" />
                  Open in Telegram
                </a>
              </Button>
              <CopyButton text={link.personUrl} label="Copy link" />
            </div>
          </div>
          <div className="space-y-1.5">
            <p>
              <strong>A group:</strong> open this link instead, pick the group and confirm adding the
              bot.
            </p>
            <Button type="button" size="sm" variant="outline" asChild>
              <a href={link.groupUrl} target="_blank" rel="noreferrer">
                Add to a group
              </a>
            </Button>
          </div>
          <p className="text-muted-foreground">
            No Start button? Send this message to @{link.botUsername}:{' '}
            <code className="select-all break-all">/start {link.code}</code>
          </p>
          <p role="status">Waiting for Telegram. The link works once, for 15 minutes.</p>
        </div>
      )}
      {expired && <p role="status">The link has expired. Make a new one.</p>}
      {error && <p role="alert" className="text-destructive">{error}</p>}
    </div>
  )
}

const Code = ({ children }: { readonly children: string }) => (
  <code className="break-all rounded bg-muted px-1 py-0.5 text-xs">{children}</code>
)

/** Step-by-step setup: the bot itself, then the chats it writes to. */
export function TelegramSetup({ ready }: { readonly ready: boolean }) {
  const [chat, setChat] = useState<Connected | null>(null)
  return (
    <div className="space-y-4 text-sm">
      <details open={!ready}>
        <summary className="cursor-pointer font-medium">
          1. Create the bot{ready && ' (done)'}
        </summary>
        <ol className="mt-2 list-decimal space-y-1.5 pl-5">
          <li>
            In Telegram, open{' '}
            <a className="underline" href="https://t.me/BotFather" target="_blank" rel="noreferrer">
              @BotFather
            </a>{' '}
            (the one with the verified mark) and press <strong>Start</strong>.
          </li>
          <li>
            Send <Code>/newbot</Code>.
          </li>
          <li>
            Send a display name, for example <Code>BlastMesh alerts</Code>.
          </li>
          <li>
            Send a username. It must be free and end in <Code>bot</Code>, for example{' '}
            <Code>example_blastmesh_bot</Code>.
          </li>
          <li>
            BotFather answers with a token like <Code>1234567890:AAF…</Code>. Copy it. It works like
            a password: do not send it to anyone. If it leaks, send <Code>/revoke</Code> to
            BotFather to replace it.
          </li>
          <li>
            On the BlastMesh server, set <Code>TELEGRAM_BOT_TOKEN</Code> to the token and restart
            BlastMesh. Telegram then shows as <strong>ready</strong> under Channels.
          </li>
        </ol>
      </details>

      <details open={ready}>
        <summary className="cursor-pointer font-medium">2. Connect the people who get alerts</summary>
        {ready ? (
          <div className="mt-2 space-y-3">
            <p>
              A bot cannot write to anyone first, so each person or group joins once through a
              one-time link.
            </p>
            <div className="space-y-1.5">
              <h3 className="font-medium">Another person or a group</h3>
              <ol className="list-decimal space-y-1.5 pl-5">
                <li>
                  Under Recipients, press <strong>Add</strong>, or the pencil next to an existing
                  recipient.
                </li>
                <li>
                  Below <strong>Telegram chat ID</strong>, press <strong>Make a join link</strong>{' '}
                  and follow it. The chat ID fills in by itself.
                </li>
                <li>
                  Fill in the name and owner groups, press <strong>Save</strong>, then{' '}
                  <strong>Send test</strong>.
                </li>
              </ol>
            </div>
            <div className="space-y-1.5">
              <h3 className="font-medium">The default recipient</h3>
              <ol className="list-decimal space-y-1.5 pl-5">
                <li>Make a join link here and follow it. The chat ID appears below.</li>
                <li>
                  On the BlastMesh server, set <Code>TELEGRAM_CHAT_ID</Code> to that chat ID and
                  restart BlastMesh.
                </li>
                <li>
                  Press <strong>Send test</strong> next to the default recipient.
                </li>
              </ol>
              <TelegramJoin onConnected={setChat} />
              {chat && (
                <div role="status" className="space-y-1.5 rounded-lg border p-3 text-xs">
                  <p>
                    Connected: {chat.chatName}
                    {chat.isGroup && ' (group)'}
                  </p>
                  <p className="select-all break-all font-mono">TELEGRAM_CHAT_ID={chat.chatId}</p>
                  <CopyButton text={`TELEGRAM_CHAT_ID=${chat.chatId}`} label="Copy" />
                </div>
              )}
            </div>
          </div>
        ) : (
          <p className="mt-2 text-muted-foreground">Finish step 1 first.</p>
        )}
      </details>
    </div>
  )
}
