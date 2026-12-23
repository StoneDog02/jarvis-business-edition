// The Privacy tab on the Business page (Feature 8): where the business's data lives and where it
// goes, in plain words, and "Delete everything" behind a clear "are you sure" card.

import { assistantName } from './identity.js';
export const DELETES = [
  `Every workspace and project: what ${assistantName()} remembers, past conversations and instructions`,
  'Reminders and the Activity record',
  'About your business pages, your profile, and your name and business name',
  'Enquiries found and their draft replies',
  'Quotes and website reports',
  'Your pinned ticket order and launch links',
  `${assistantName()}’s own logs`,
];
export const KEEPS = 'Your keys, your Google sign-ins, your connected sources (like Linear), your settings (like quiet hours and the spending limit) and this month’s spending total, so the limit keeps protecting you.';

export function createPrivacyTab() {
  const st = { confirming: false, busy: false, msg: '' };
  return {
    id: 'privacy',
    label: 'Privacy',
    render(_s, api) {
      const { esc } = api;
      if (st.confirming) {
        return `
          <div class="dangercard" role="alertdialog" aria-labelledby="delh" aria-describedby="deld">
            <h3 id="delh">Delete everything ${assistantName()} keeps about your business?</h3>
            <div id="deld">
              <p>This deletes, from this computer:</p>
              <ul>${DELETES.map((d) => `<li>${esc(d)}</li>`).join('')}</ul>
              <p><b>It stays:</b> ${esc(KEEPS)}</p>
              <p>Nothing in your Google account (emails, calendar, Drive files) or on your website is touched.</p>
              <p><b>This can’t be undone.</b></p>
            </div>
            ${st.msg ? `<p class="err" role="status">${esc(st.msg)}</p>` : ''}
            <div class="btns">
              <button type="button" class="btn danger" data-act="del-yes"${st.busy ? ' disabled' : ''}>${st.busy ? 'Deleting…' : 'Yes, delete everything'}</button>
              <button type="button" class="btn primary" data-act="del-no"${st.busy ? ' disabled' : ''}>Keep everything</button>
            </div>
          </div>`;
      }
      return `
        <h3 class="qh">Where your information stays</h3>
        <p>Everything ${assistantName()} keeps is in one folder on this computer: what it remembers, past conversations, reminders, the Activity record, your About page, enquiries, quotes and website reports. Your keys are in a settings file on this computer and are never shown in this window.</p>
        <h3 class="qh">What goes out, and to whom</h3>
        <ul class="privlist">
          <li><b>Claude (Anthropic)</b> writes ${assistantName()}’s answers. With each message it gets what you say or type, what ${assistantName()} remembers and your About page. To find and answer enquiries it gets each email’s sender, subject and preview, and the text of an enquiry you ask it to reply to. Documents you add to the About page go to it once, to write the draft.</li>
          <li><b>Google</b>: ${assistantName()} reads your calendar and email through your own Google sign-in. It only sends an email, changes your calendar or saves to Drive after you approve a card.</li>
          <li><b>Linear</b> (only if you connect it): ${assistantName()} reads tickets with your own key, when a question needs them, and cannot change them. What it reads (titles, descriptions, comments and names) goes to Claude to answer you, and what ${assistantName()} says about them goes to your voice service.</li>
          <li><b>ElevenLabs</b> or <b>Fish Audio</b> (only the one you choose as your voice) gets the words ${assistantName()} speaks, to make the voice. <b>Deepgram</b> (only if you added its key) hears you while you talk to ${assistantName()}.</li>
          <li><b>Your website</b>: ${assistantName()} reads its public pages, like any visitor, and looks up its renewal date in the public domain register. It never changes the website or fills in its forms.</li>
        </ul>
        <p>Nothing is sent to the person who made ${assistantName()}.</p>
        <h3 class="qh">Delete everything</h3>
        <p>Wipes what ${assistantName()} keeps on this computer. You’ll be asked to confirm first.</p>
        ${st.msg ? `<p class="ok" role="status">${esc(st.msg)}</p>` : ''}
        <div class="btns"><button type="button" class="btn dangerq" data-act="del-ask">Delete everything…</button></div>`;
    },
    async onAct(act, _b, _s, api) {
      if (act === 'del-ask') { st.confirming = true; st.msg = ''; api.render(); api.sheet().querySelector('[data-act="del-no"]')?.focus(); return; }
      if (act === 'del-no') { st.confirming = false; st.msg = 'Nothing was deleted.'; api.render(); return; }
      if (act === 'del-yes') {
        st.busy = true; api.render();
        const out = await api.bizPost('privacy/delete-all', { confirm: 'delete everything' });
        st.busy = false;
        if (out.ok) {
          // Start afresh: the window reloads into the setup screen.
          location.reload();
          return;
        }
        st.msg = out.kind === 'partly' ? `Some files couldn’t be deleted. Close ${assistantName()}, open it again and try once more.` : api.writeError(out.kind);
        api.render();
      }
    },
  };
}
