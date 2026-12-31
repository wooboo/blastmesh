/** The level sets the priority of a message; how each priority sounds is set on the phone. */
export function NtfySounds() {
  return (
    <div className="space-y-4 text-sm">
      <p className="text-muted-foreground">
        Critical alerts arrive with max priority, warnings with default priority, information with
        low priority. The phone decides how each one sounds.
      </p>

      <details>
        <summary className="cursor-pointer font-medium">Android</summary>
        <ol className="mt-2 list-decimal space-y-1.5 pl-5">
          <li>
            In the settings of the phone, open the notifications of the ntfy app and allow them.
          </li>
          <li>
            In the ntfy app, open the topic. If its notifications are muted, unmute them. In the
            menu of the topic, choose <strong>Enable instant delivery</strong>, or alerts can be
            many minutes late.
          </li>
          <li>
            Open <strong>Settings</strong>, then <strong>Channel settings</strong>. In{' '}
            <strong>Max priority</strong>, pick a loud sound and allow it to override Do Not
            Disturb. This is for critical alerts.
          </li>
          <li>
            In <strong>Default priority</strong>, pick a normal sound for warnings. Leave{' '}
            <strong>Low priority</strong> silent.
          </li>
          <li>
            To make critical alerts ring until you dismiss them, turn on{' '}
            <strong>Keep alerting for highest priority</strong> in Settings.
          </li>
        </ol>
      </details>

      <details>
        <summary className="cursor-pointer font-medium">iPhone</summary>
        <ol className="mt-2 list-decimal space-y-1.5 pl-5">
          <li>Update the ntfy app. Critical alerts need version 1.9 or newer.</li>
          <li>
            In the settings of the iPhone, open the notifications of ntfy and allow notifications
            and sounds.
          </li>
          <li>
            In the settings of the ntfy app, turn on{' '}
            <strong>Critical alerts for max priority</strong> and allow them. Critical alerts then
            sound in silent mode and during Focus.
          </li>
        </ol>
      </details>

      <p>
        To check, an admin presses <strong>Send test</strong> under Recipients and picks a level.
        Lock the phone first.
      </p>
    </div>
  )
}
