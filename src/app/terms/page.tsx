import type { Metadata } from 'next'
import Link from 'next/link'
import LegalPage from '@/components/legal/LegalPage'
import { COMPANY, PRODUCT, SUPPORT_EMAIL } from '@/lib/learning-consent'

export const metadata: Metadata = {
  title: `Terms of Service | ${PRODUCT}`,
  description: `The terms for using ${PRODUCT}.`,
}

const Support = () => <a href={`mailto:${SUPPORT_EMAIL}`}>{SUPPORT_EMAIL}</a>
const Privacy = () => <Link href="/privacy">Privacy Policy</Link>

/**
 * The terms of service. Modelled on WeldShift's terms; there is no governing-law or
 * dispute section because WeldShift's has none and none has been decided.
 *
 * The first paragraph of section 6 ("Your content") is approved wording. Do not edit a
 * sentence in it without a new approval from the owner.
 */
export default function TermsPage() {
  return (
    <LegalPage
      title="Terms of Service"
      other={{ href: '/privacy', label: 'Privacy Policy' }}
      intro={
        <p>
          {PRODUCT} is a product of {COMPANY} ({'"AllShift"'}, {'"we"'}). These are the terms for using it.
          Questions: <Support />.
        </p>
      }
    >
      <section>
        <h2>1. Acceptance of terms</h2>
        <p>
          By signing in to or using {PRODUCT} ({'"the Service"'}), you agree to these Terms of Service and to
          our <Privacy />. If you do not agree, do not use the Service.
        </p>
      </section>

      <section>
        <h2>2. Who may use it</h2>
        <p>You must be 18 or older to use the Service. If you use it for a business, you confirm you are allowed to act for that business.</p>
      </section>

      <section>
        <h2>3. What the Service does</h2>
        <p>
          {PRODUCT} is an AI marketing tool. It finds public conversations related to your brands, drafts replies,
          content and outreach emails, posts and sends them through the accounts you connect, and reports on the results.
        </p>
        <p>
          {PRODUCT} posts a reply only when you approve it or tell Shift to post it. When you approve a business for
          email outreach, {PRODUCT} sends up to three emails over about a week from your connected Gmail account, and
          stops when the person replies, the email bounces or they unsubscribe.
        </p>
      </section>

      <section>
        <h2>4. Your account</h2>
        <ul>
          <li>Accounts are set up by AllShift. There is no public sign-up today.</li>
          <li>Keep your password to yourself. You are responsible for what happens under your sign-in.</li>
          <li>Each person needs their own sign-in. People you add to your workspace act in that workspace, and you are responsible for what they do there.</li>
          <li>Tell us at <Support /> if you think someone else has used your account.</li>
        </ul>
      </section>

      <section>
        <h2>5. Acceptable use</h2>
        <p>You agree not to misuse the Service. Prohibited activities include:</p>
        <ul>
          <li>Sending spam, or emailing people who have asked not to be contacted.</li>
          <li>Posting or sending anything false, misleading, harassing or unlawful, or pretending to be someone you are not.</li>
          <li>Hiding your connection to a brand where a platform or the law requires you to disclose it.</li>
          <li>Breaking the rules of Reddit, YouTube, Google, X, LinkedIn or any other platform you use through the Service.</li>
          <li>Breaking the laws that apply to marketing email, including the US CAN-SPAM Act. Outreach emails must carry a real mailing address for your business and a working unsubscribe link, and {PRODUCT} adds both from your brand settings.</li>
          <li>Attempting to reverse engineer the platform, sharing account credentials, or trying to get into another customer&apos;s data.</li>
          <li>Violating any applicable law or regulation.</li>
        </ul>
      </section>

      <section>
        <h2>6. Your content</h2>
        <p>
          You keep ownership of your content. You give {COMPANY} permission to store and process it to run {PRODUCT} for
          you. If you turn on {'"Help Shift learn"'}, you also give permission to use it as described
          in <Link href="/privacy#how-shift-learns">{'"How Shift learns"'}</Link>{' '}in the Privacy Policy, including to
          train AllShift&apos;s own AI models. We do not sell your content.
        </p>
        <p>You are responsible for your content, and you confirm you have the right to use what you put into the Service.</p>
      </section>

      <section>
        <h2>7. AI-generated content</h2>
        <p>
          {PRODUCT} uses AI to score conversations and to draft replies, posts and emails. Drafts and suggestions may
          be wrong, incomplete or unsuitable for the place you post them. Read them before you approve them. You are
          responsible for everything you publish or send through the Service, including what Shift drafted.
        </p>
        <p>{PRODUCT} does not promise any result from a post or an email, such as replies, visits, sign-ups or sales.</p>
      </section>

      <section>
        <h2>8. Connected accounts and other platforms</h2>
        <p>
          The Service works with other companies&apos; services, including Reddit, YouTube and Gmail. Your use of
          those is also subject to their respective terms of service. A platform can remove a post, limit or suspend
          your account, or change what it allows, and {PRODUCT} does not control that. {PRODUCT} is not responsible
          for the availability or accuracy of third-party services.
        </p>
      </section>

      <section>
        <h2>9. Price</h2>
        <p>
          {PRODUCT} does not charge for the Service today, and it does not ask for a card. If that changes, we will
          update these Terms and tell you before you are charged anything.
        </p>
      </section>

      <section>
        <h2>10. Termination</h2>
        <p>
          You may stop using the Service at any time. To delete your account, email <Support /> from your account email
          address; deletion removes your data as described in our <Privacy />. We reserve the right to suspend or
          terminate accounts that violate these Terms.
        </p>
      </section>

      <section>
        <h2>11. Disclaimer of warranties</h2>
        <p>
          The Service is provided {'"as is"'} without warranties of any kind. {PRODUCT} does not guarantee that the
          Service will be uninterrupted or error-free, that drafts will be accurate, or that a post or email will be
          accepted by a platform or reach the person it was sent to. Use of the Service is at your own risk.
        </p>
      </section>

      <section>
        <h2>12. Limitation of liability</h2>
        <p>
          To the maximum extent permitted by law, {COMPANY} shall not be liable for any indirect, incidental, or
          consequential damages arising from your use of the Service. Our total liability shall not exceed the amount
          you paid us in the 12 months preceding the claim.
        </p>
      </section>

      <section>
        <h2>13. Changes to these terms</h2>
        <p>
          We may update these Terms from time to time. When we do, we update the date at the top, and material
          changes are announced in the app or by email. Continued use of the Service after changes constitutes
          acceptance of the new Terms.
        </p>
      </section>

      <section>
        <h2>14. Contact</h2>
        <p>{COMPANY}. Email <Support />.</p>
      </section>
    </LegalPage>
  )
}
