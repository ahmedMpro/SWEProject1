import { fmtDateTime } from '../format';
import { t } from '../i18n';

/**
 * The conversation on a student report, oldest first. `viewer` decides which side is "You" and sits on the end edge
 * (logical alignment, so it mirrors in RTL). Messages are plain text from the server's issue_messages table.
 */
export default function IssueThread({ messages, viewer, studentName }) {
  if (!messages?.length) return null;
  return (
    <ol className="thread" aria-label={t('Conversation')}>
      {messages.map((m) => {
        const mine = m.sender === viewer;
        const who = mine ? t('You') : m.sender === 'admin' ? t('The transport team') : studentName || t('Student');
        return (
          <li key={m.id} className={`thread-msg ${m.sender}${mine ? ' mine' : ''}`}>
            <b>{who}</b>
            <span>{m.body}</span>
            <time dateTime={m.created_at}>{fmtDateTime(m.created_at)}</time>
          </li>
        );
      })}
    </ol>
  );
}
