import type { Metadata } from 'next'
import Link from 'next/link'
import LegalPage from '@/components/legal/LegalPage'
import { COMPANY, PRODUCT, SUPPORT_EMAIL } from '@/lib/learning-consent'

export const metadata: Metadata = {
  title: `Privacy Policy | ${PRODUCT}`,
  description: `What ${PRODUCT} collects, what it is used for, who receives it and how to have it deleted.`,
}

const Support = () => <a href={`mailto:${SUPPORT_EMAIL}`}>{SUPPORT_EMAIL}</a>
const GOOGLE_POLICY = 'https://developers.google.com/terms/api-services-user-data-policy'
const GOOGLE_PERMISSIONS = 'https://myaccount.google.com/permissions'

/**
 * The privacy policy. Every statement here was checked against the code on 2026-12-25;
 * when the product starts collecting, sending or keeping something new, this page
 * changes in the same pull request and TERMS_VERSION moves to that day.
 *
 * Section 5 ("How Shift learns") is approved wording. Do not edit a sentence in it
 * without a new approval from the owner.
 */
export default function PrivacyPage() {
  return (
    <LegalPage
      title="Privacy Policy"
      other={{ href: '/terms', label: 'Terms of Service' }}
      intro={
        <p>
          {PRODUCT} is a product of {COMPANY} ({'"AllShift"'}, {'"we"'}). {PRODUCT} finds public conversations
          about the things your business sells, drafts replies, posts and emails for you to approve, and shows you
          what worked. This policy says what {PRODUCT} collects, what we do with it, who else receives it, and how
          to have it deleted. Questions: <Support />.
        </p>
      }
    >
      <section>
        <h2>1. What we collect, and how</h2>

        <h3>Your account</h3>
        <ul>
          <li>Your email address and a password. Sign-in is handled by Supabase, our database and sign-in provider.</li>
          <li>A display name, if one was set when your account was created.</li>
          <li>If you were added to someone else&apos;s workspace: your first name and which workspace you belong to.</li>
        </ul>

        <h3>What you tell {PRODUCT} about your business</h3>
        <ul>
          <li>For each brand: its name, tagline, description, website, keywords, the communities to watch, notes on how it should sound, the disclosure line to add to replies, and a video link.</li>
          <li>For email outreach: the sender name and sender email address, the mailing address shown at the bottom of each email, and the kinds of business to look for.</li>
        </ul>

        <h3>What {PRODUCT} finds and writes for you</h3>
        <ul>
          <li>Public posts and videos that match your keywords, found on Reddit, YouTube, X and LinkedIn: the title, the text, the link, the community, and the public username of the person who posted it.</li>
          <li>The score {PRODUCT} gave each one and why, and the reply it drafted.</li>
          <li>What you did with each draft: approved, edited, posted or dismissed, the reason for a dismissal, and the reply as it was posted.</li>
          <li>Posts and other content you ask {PRODUCT} to write.</li>
        </ul>

        <h3>Conversations with Shift</h3>
        <ul>
          <li>What you type to Shift, the AI assistant in {PRODUCT}, is sent to our AI provider so Shift can answer.</li>
          <li>We keep a shortened note of each exchange as Shift&apos;s memory, so it can pick up where you left off. The memory belongs to your sign-in, not to the whole workspace.</li>
          <li>Ideas and feedback you give Shift about {PRODUCT} itself are saved so we can act on them.</li>
        </ul>

        <h3>Accounts you connect</h3>
        <ul>
          <li>Reddit: the access keys Reddit issues to {PRODUCT} and your Reddit username.</li>
          <li>YouTube (a Google account): the access keys Google issues and your channel name.</li>
          <li>Gmail (a Google account): the access keys Google issues and the email address.</li>
        </ul>
        <p>You connect each one yourself, and only the workspace owner can. Section 4 says exactly what {PRODUCT} does with a Google account.</p>

        <h3>How your drafts did</h3>
        <ul>
          <li>Whether you kept, changed or rejected a draft, your edited version, and part of the post it answered.</li>
          <li>After you post a reply, {PRODUCT} looks at the public post again later and records its votes, how many replies it got and whether it was removed.</li>
        </ul>

        <h3>People you contact through outreach</h3>
        <ul>
          <li>Businesses {PRODUCT} finds for you through Google Places: the company name, website, city and state.</li>
          <li>A contact name and email address, when the business publishes them on its own website.</li>
          <li>The emails drafted and sent to them, and whether each one was answered, bounced or unsubscribed.</li>
          <li>A do-not-email list of every address that unsubscribed or bounced.</li>
        </ul>

        <h3>Visits from your links</h3>
        <ul>
          <li>{PRODUCT} gives your posts and emails tracked links. When someone opens one, we record which link it was, the page they landed on, the page they came from and their browser type. We do not store their IP address.</li>
          <li>If that visitor signs up for or pays for another AllShift product, that product tells {PRODUCT} so, with its own internal account number and no name or email address.</li>
        </ul>

        <h3>Diagnostics</h3>
        <ul>
          <li>While you use {PRODUCT}, your browser keeps a short running list of the pages you opened, the labels of the buttons you pressed and any requests that failed. Nothing you type into a field is recorded.</li>
          <li>When something breaks, that list is sent to us in an automatic problem report, with your browser type, screen size and the version of {PRODUCT} you were using. It is also sent along when you talk to Shift, so Shift can see where you are.</li>
        </ul>

        <h3>Cookies and your device</h3>
        <ul>
          <li>Cookies that keep you signed in, and a short-lived cookie while you connect an outside account.</li>
          <li>A random session number in your browser, used to group one visit&apos;s diagnostics.</li>
          <li>{PRODUCT} has no advertising or analytics trackers.</li>
        </ul>
      </section>

      <section>
        <h2>2. How we use it</h2>
        <ul>
          <li>To run {PRODUCT} for you: find conversations, score them, draft replies, content and emails, post and send what you approve, and show you the results.</li>
          <li>So Shift can answer you and remember earlier conversations.</li>
          <li>To check how posted replies did, and show you which approaches work.</li>
          <li>To email you a daily brief about your brands.</li>
          <li>To honor unsubscribe requests and keep outreach emails within the law.</li>
          <li>To find and fix problems. Problem reports are read by an AI model, and a report about a fault in our code can start an automated fix.</li>
          <li>To keep the service secure and to meet legal obligations.</li>
          <li>To help Shift learn, only if you say yes. See section 5.</li>
        </ul>
        <p>We do not sell your data, and we do not use it for advertising.</p>
        <p>
          Your drafts, results and Shift&apos;s memory are kept in {PRODUCT}&apos;s own database for the uses above whether
          or not you turn on {'"Help Shift learn"'}. They go into the shared learning record, and are used to train
          AllShift&apos;s own AI models, only if you have said yes.
        </p>
      </section>

      <section>
        <h2>3. Who receives it</h2>
        <p>These companies handle data for us so {PRODUCT} can work. Each gets only what its job needs.</p>
        <ul>
          <li><strong>Supabase</strong> (database and sign-in): everything {PRODUCT} stores.</li>
          <li><strong>Vercel</strong> (hosting): runs the site, so requests and responses pass through it.</li>
          <li><strong>Anthropic</strong> (the AI model behind Shift): your brand details, the public posts being scored, your messages to Shift, the details of a business being emailed, and problem reports. Anthropic&apos;s commercial terms do not allow it to train its models on what we send it.</li>
          <li><strong>Voyage AI</strong> (search over Shift&apos;s memory): the text of what you ask Shift and of Shift&apos;s memory notes, to turn them into a searchable form.</li>
          <li><strong>Resend</strong> (email delivery): your email address and the contents of your daily brief.</li>
          <li><strong>Google</strong>: the reply you approve for a YouTube video, the outreach emails you approve (sent through your Gmail account), and the search words used to find businesses and videos.</li>
          <li><strong>Reddit</strong>: the reply you approve, posted from your Reddit account.</li>
          <li><strong>Brave Search, Serper and X</strong> (finding public posts): search words built from your keywords.</li>
          <li><strong>GitHub</strong> (where our code is kept): a problem report about a fault in our code, with the page it happened on and the diagnostics list, so the fix can be made.</li>
        </ul>
        <p>It is also seen by:</p>
        <ul>
          <li>The people you reply to and email: what you approve is published or sent in your name.</li>
          <li>People you add to your workspace: they see the workspace&apos;s brands, drafts and results.</li>
          <li>AllShift staff, when needed to support you or fix a problem.</li>
          <li>Authorities, when the law requires it.</li>
        </ul>
      </section>

      <section>
        <h2>4. Google account data (YouTube and Gmail)</h2>
        <p>Connecting a Google account is optional. {PRODUCT} asks for these permissions and uses them only as described:</p>
        <ul>
          <li><strong>YouTube</strong> (<code>youtube.force-ssl</code>): to post the comment replies you approve, and to read your channel name so you can see which channel is connected.</li>
          <li><strong>Gmail, send</strong> (<code>gmail.send</code>): to send the outreach emails you approve, from your own address.</li>
          <li><strong>Gmail, read</strong> (<code>gmail.readonly</code>): to read your address and send-as settings, and to check the sender line of the email threads {PRODUCT} itself started, so it knows whether someone replied or the email bounced and stops the follow-ups. {PRODUCT} does not read or store the body of any email in your mailbox.</li>
        </ul>
        <p><strong>What we store:</strong> the access keys Google issues, your channel name or email address, the identifiers of the emails {PRODUCT} sent, and whether each was answered or bounced.</p>
        <p><strong>What we never do:</strong> we do not sell or rent this data, do not use it for advertising, do not let people read it except with your permission, for security, or to comply with law, and do not use it to train AI or machine-learning models.</p>
        <p>
          <strong>Disconnecting:</strong> you can disconnect YouTube in Settings. To disconnect Gmail, remove {PRODUCT}&apos;s
          access at <a href={GOOGLE_PERMISSIONS} target="_blank" rel="noopener noreferrer">myaccount.google.com/permissions</a> or
          email <Support /> and we will delete the stored keys.
        </p>
        <p>
          {PRODUCT}&apos;s use and transfer of information received from Google APIs to any other app will adhere to
          the <a href={GOOGLE_POLICY} target="_blank" rel="noopener noreferrer">Google API Services User Data Policy</a>,
          including the Limited Use requirements.
        </p>
      </section>

      <section id="how-shift-learns">
        <h2>5. How Shift learns</h2>
        <p>Shift is the AI assistant in {PRODUCT}. It gets better by learning from how people use it. This section says what that means and how to turn it off.</p>

        <h3>What Shift learns from</h3>
        <ul>
          <li>What you ask Shift and what it answers.</li>
          <li>The corrections you make, and whether you kept, changed or threw out what Shift suggested.</li>
          <li>How things turned out, where {PRODUCT} knows.</li>
          <li>Which features you use.</li>
        </ul>

        <h3>What we do with it</h3>
        <p>We keep it in a learning record shared across the AllShift family of products and use it to make Shift more accurate and more useful. That includes training and testing AllShift&apos;s own AI models.</p>

        <h3>What we do first</h3>
        <p>Passwords and keys are cut out before anything is stored. Before anything is used to train a model, we remove the names, phone numbers, email addresses and street addresses we can detect.</p>

        <h3>What is never used for training</h3>
        <ul>
          <li>Anything from a Google account you connect.</li>
          <li>Bank and card details.</li>
          <li>Anything from an account whose owner is under 18.</li>
        </ul>
        <p>We do not sell your data. Other customers never see your content.</p>

        <h3>Other companies&apos; AI</h3>
        <p>Shift is built on AI services from other companies, listed in this policy. This section is about AllShift&apos;s own models. Anthropic&apos;s commercial terms do not allow it to train its models on what we send it.</p>

        <h3>Your choice</h3>
        <p>Learning is off until you say yes. Shift asks you once. If you say yes, you can turn it off at any time in Settings, under {'"Help Shift learn"'}. When it is off, nothing new of yours is used for training and what we already hold is left out of future training. We cannot take back what a model has already learned. {PRODUCT} works the same either way, and no feature or price depends on your answer.</p>

        <h3>How long we keep it, and deleting it</h3>
        <p>We keep your learning records while your account is open and learning is on. If you delete your account, your records are removed from the learning record too. You can also ask us to delete them at any time at <Support />.</p>
      </section>

      <section>
        <h2>6. Where it is kept</h2>
        <p>
          {PRODUCT}&apos;s data is kept in a database run by Supabase, and the site runs on Vercel. Your browser talks
          to {PRODUCT}{' '}over an encrypted connection (HTTPS). Database rules keep each workspace&apos;s brands, drafts and
          results apart from every other workspace&apos;s.
        </p>
      </section>

      <section>
        <h2>7. How long we keep it, and deleting it</h2>
        <ul>
          <li>We keep your data while your account is open.</li>
          <li>You can dismiss drafts and disconnect Reddit and YouTube yourself, in {PRODUCT}.</li>
          <li>{PRODUCT} does not have a delete-account button yet. To delete your account and its data, or any part of it, email <Support /> from your account email address and we will delete it within 30 days.</li>
          <li>The do-not-email list is the exception: we keep an address that unsubscribed or bounced so it is never emailed again.</li>
          <li>If you received an email sent through {PRODUCT} and want it to stop, use the unsubscribe link in that email. To have your details removed, write to <Support />.</li>
        </ul>
      </section>

      <section>
        <h2>8. Your choices</h2>
        <ul>
          <li>Turn {'"Help Shift learn"'} on or off at any time in <Link href="/settings">Settings</Link>.</li>
          <li>Connect or disconnect outside accounts.</li>
          <li>Nothing is posted or emailed in your name until you approve it or tell Shift to post it. An approved outreach email is followed by up to two automatic follow-ups, which stop when the person replies, the email bounces or they unsubscribe.</li>
          <li>Ask us for a copy of your data, a correction, or deletion at <Support />.</li>
        </ul>
      </section>

      <section>
        <h2>9. Children</h2>
        <p>{PRODUCT} is for people aged 18 or older. It is not meant for children, and we do not knowingly collect data from anyone under 18. If you believe a minor has an account, tell us at <Support /> and we will delete it.</p>
      </section>

      <section>
        <h2>10. Changes to this policy</h2>
        <p>When this policy changes we update the date at the top. Material changes are announced in the app or by email.</p>
      </section>

      <section>
        <h2>11. Contact</h2>
        <p>{COMPANY}. Email <Support />.</p>
      </section>
    </LegalPage>
  )
}
