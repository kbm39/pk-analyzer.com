import { Link } from 'react-router-dom'
import '../welcome.css'

/* Every example on this page is real data from the founder's own account.
   Personal details (card numbers, names, home address, health and household
   spending) are blacked out or left out. */

function R({ w = 6 }: { w?: number }) {
  return <span className="redact" style={{ width: `${w}ch` }} aria-label="redacted" />
}

const stats = [
  { n: '3,776', label: 'transactions organized' },
  { n: '73', label: 'statements read' },
  { n: '6', label: 'cards and accounts, told apart' },
  { n: '188', label: 'payee rules learned' },
]

const octoberRows: [string, string, string, string, string][] = [
  ['Oct 29', 'OAK TREE GUN CLUB', '-126.35', 'Guns', 'Amex Blue Business Cash'],
  ['Oct 28', 'SMOKIN BARREL GUNS SIMI VALLEY CA', '-735.72', 'Guns', 'Citibank'],
  ['Oct 27', 'FEDEX - EXPRESS', '-44.19', 'PK', 'Amex Blue Business Cash'],
  ['Oct 25', 'CURSOR, AI POWERED IDE', '-60.00', 'PK', 'Amex Blue Business Cash'],
  ['Oct 25', "CARL'S JR SID 397", '-15.11', 'Guns', 'Amex Blue Business Cash'],
  ['Oct 23', 'BT*FIVERR *', '-378.75', 'PK', 'Amex Blue Business Cash'],
  ['Oct 22', 'AMAZON MEDIA GROUP SERVICE', '-500.73', 'PK', 'Amex Bonvoy Bevy'],
  ['Oct 21', 'KLINGAI.COM', '-159.99', 'PK', 'Amex Blue Business Cash'],
]

export default function WelcomePage() {
  return (
    <div className="wl">
      <header className="wl-top">
        <div className="wl-wrap wl-top-in">
          <span className="wl-logo">PK Analyzer</span>
          <nav>
            <a href="#tour">Watch the tour</a>
            <a href="#how">How it works</a>
            <a href="#tax">Tax time</a>
            <a href="#security">Security</a>
            <Link to="/login" className="wl-btn wl-btn-sm">Sign in</Link>
          </nav>
        </div>
      </header>

      <section className="wl-hero">
        <div className="wl-wrap">
          <p className="wl-kicker">For small business owners, writers and freelancers</p>
          <h1>Every card. Every statement. One clear picture.</h1>
          <p className="wl-lead">
            Drop in your credit card statements, bank exports and Quicken files. PK Analyzer reads them,
            removes the duplicates, sorts every charge into your categories and remembers how you like
            things filed. At tax time, your business expenses, mileage and receipts are already organized.
          </p>
          <div className="wl-cta">
            <a className="wl-btn" href="#tour">Watch the 3-minute tour</a>
            <Link to="/login" className="wl-btn wl-btn-ghost">Sign in</Link>
            <a className="wl-btn wl-btn-ghost" href="mailto:kmartin@pandkpublications.com?subject=PK%20Analyzer%20access">
              Request access
            </a>
          </div>
          <div className="wl-stats">
            {stats.map((s) => (
              <div key={s.label}>
                <strong>{s.n}</strong>
                <span>{s.label}</span>
              </div>
            ))}
          </div>
          <p className="wl-note">Real numbers from one account, January 2025 to December 2026.</p>
        </div>
      </section>

      <section id="tour" className="wl-sec wl-tour">
        <div className="wl-wrap">
          <h2>See it in three minutes</h2>
          <p className="wl-lead">
            A narrated tour with captions: uploading, duplicates, categories, exports, tax time, a real hard
            call talked through, and how your data is protected.
          </p>
          <figure className="wl-video wl-video-main">
            <video controls preload="metadata" poster="/tour-poster.jpg" playsInline>
              <source src="/tour.mp4" type="video/mp4" />
            </video>
          </figure>
        </div>
      </section>

      <section id="how" className="wl-sec">
        <div className="wl-wrap wl-grid">
          <div>
            <p className="wl-step">1</p>
            <h2>Upload anything your bank gives you</h2>
            <p>
              PDF statements, Excel downloads, CSV files and Quicken reports all work. PK Analyzer reads
              each one, finds every transaction and works out which card it came from, so six cards from
              two banks never get mixed up.
            </p>
            <ul className="wl-points">
              <li>Scanned statements are read too</li>
              <li>Each charge keeps its source file, so you can always trace it back</li>
              <li>Money in and money out are fixed automatically when a bank flips the signs (1,219 charges in 15 statements, in this account)</li>
            </ul>
          </div>
          <figure className="wl-shot" aria-label="Upload results">
            <div className="wl-shot-bar">Upload results</div>
            <table>
              <thead>
                <tr><th>File</th><th>Recognized as</th><th className="wl-num">Lines</th></tr>
              </thead>
              <tbody>
                <tr><td>2026-11-11.pdf</td><td>Amex Blue Business Cash, ending <R w={5} /></td><td className="wl-num">76</td></tr>
                <tr><td>activity-23.xlsx</td><td>Amex Platinum, ending <R w={5} /></td><td className="wl-num">78</td></tr>
                <tr><td>October 30.pdf</td><td>Citibank, ending <R w={4} /></td><td className="wl-num">92</td></tr>
                <tr><td>2026-11-13.pdf</td><td>Amex Bonvoy Bevy, ending <R w={5} /></td><td className="wl-num">8</td></tr>
              </tbody>
            </table>
          </figure>
        </div>
      </section>

      <section className="wl-sec wl-alt">
        <div className="wl-wrap wl-grid wl-rev">
          <div>
            <p className="wl-step">2</p>
            <h2>Duplicates caught before they count twice</h2>
            <p>
              Load the same statement twice and PK Analyzer stops and asks. Bring in a checkbook ledger
              that repeats your card charges and it lines them up, same amount within a few days, and
              marks the copies for you to review.
            </p>
            <ul className="wl-points">
              <li>22 copies found between one Quicken file and the card statements for 2026</li>
              <li>You decide: keep, skip or reload</li>
            </ul>
          </div>
          <figure className="wl-shot" aria-label="Duplicate review">
            <div className="wl-shot-bar">Possible duplicate</div>
            <div className="wl-dup">
              <div>
                <span className="wl-tag">Quicken ledger</span>
                <p className="wl-mono">Jan 19, 2026 &nbsp; Fiverr</p>
                <p className="wl-amt">-$833.45</p>
              </div>
              <div className="wl-eq">=</div>
              <div>
                <span className="wl-tag wl-tag-card">Amex Blue Business Cash</span>
                <p className="wl-mono">Jan 19, 2026 &nbsp; BT*FIVERR *</p>
                <p className="wl-amt">-$833.45</p>
              </div>
            </div>
            <div className="wl-dup-act">
              <span className="wl-chip wl-chip-on">Mark copy for deletion</span>
              <span className="wl-chip">Keep both</span>
            </div>
          </figure>
        </div>
      </section>

      <section className="wl-sec">
        <div className="wl-wrap wl-grid">
          <div>
            <p className="wl-step">3</p>
            <h2>File a payee once. It stays filed.</h2>
            <p>
              Change a charge's category and PK Analyzer saves it as a rule for that payee. Every future
              statement is sorted the same way, so the work shrinks each month.
            </p>
            <ul className="wl-points">
              <li>Quicken checkbook files keep their own categories</li>
              <li>Credit card statements, like American Express, get your saved rules automatically</li>
              <li>188 rules learned in this account</li>
              <li>Newest first, with each month set apart</li>
              <li>Source file and card on every line</li>
            </ul>
          </div>
          <figure className="wl-shot" aria-label="Transactions for October 2026">
            <div className="wl-shot-bar">Transactions</div>
            <table className="wl-tx">
              <thead>
                <tr><th>Date</th><th>Payee and card</th><th className="wl-num">Amount</th><th>Category</th></tr>
              </thead>
              <tbody>
                <tr className="wl-month"><td colSpan={4}>October 2026</td></tr>
                {octoberRows.map((r) => (
                  <tr key={r[0] + r[1]}>
                    <td>{r[0]}</td>
                    <td>
                      <span className="wl-mono">{r[1]}{r[1].startsWith('FEDEX') ? <> <R w={12} /></> : null}</span>
                      <span className="wl-acct">{r[4]}</span>
                    </td>
                    <td className="wl-num">{r[2]}</td>
                    <td><span className={`wl-cat wl-cat-${r[3].toLowerCase()}`}>{r[3]}</span></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </figure>
        </div>
      </section>

      <section className="wl-sec wl-alt">
        <div className="wl-wrap wl-grid wl-rev">
          <div>
            <p className="wl-step">4</p>
            <h2>Export exactly what you need</h2>
            <p>
              Pick a date range and tick the categories you want. PK Analyzer builds a spreadsheet with
              totals, ready for your accountant, your partner or your own records.
            </p>
          </div>
          <figure className="wl-shot" aria-label="Export panel">
            <div className="wl-shot-bar">Export</div>
            <div className="wl-export">
              <div className="wl-range">
                <span className="wl-chip">This month</span>
                <span className="wl-chip wl-chip-on">This year</span>
                <span className="wl-chip">Last year</span>
                <span className="wl-chip">All dates</span>
              </div>
              <p className="wl-mono">From 01/01/2026 &nbsp; To 12/31/2026</p>
              <ul className="wl-checks">
                <li className="on">PK <span>596 transactions</span></li>
                <li className="on">Guns <span>121 transactions</span></li>
                <li className="on">Transport <span>115 transactions</span></li>
                <li>Food &amp; Dining <span>105 transactions</span></li>
                <li><R w={10} /> <span><R w={4} /> transactions</span></li>
              </ul>
              <span className="wl-btn wl-btn-sm">Download spreadsheet</span>
            </div>
          </figure>
        </div>
      </section>

      <section id="talk" className="wl-sec">
        <div className="wl-wrap">
          <p className="wl-step">5</p>
          <h2>Talk through the hard calls</h2>
          <p className="wl-lead">
            Some questions have real money on the line and no button to press. Ask the assistant in plain
            English. It answers from your own transactions, explains the rule, asks for the facts only you
            know, and proposes the change. Nothing changes until you press Apply.
          </p>
          <div className="wl-grid wl-talk">
            <figure className="wl-video">
              <video controls preload="metadata" poster="/hard-calls-poster.jpg" playsInline>
                <source src="/hard-calls.mp4" type="video/mp4" />
              </video>
              <figcaption>The hard-call part of the tour on its own: 86 seconds, narrated, with captions.</figcaption>
            </figure>
            <figure className="wl-shot" aria-label="Assistant conversation">
              <div className="wl-shot-bar">Assistant</div>
              <div className="wl-chat">
                <p className="wl-q">If we reduced the guns and included a portion for enjoyment, would that go a long way with the Internal Revenue Service?</p>
                <div className="wl-a">
                  <p>Yes, and it is the honest way to handle mixed-use spending. The personal part of a mixed expense is not deductible anyway.</p>
                  <p>Range costs running about six times your royalties invite a hobby-loss question, which could put the whole business loss at risk. A reasonable split you document removes that red flag, shows good faith and helps guard against a 20% accuracy penalty.</p>
                  <p>You can use a flat percentage, or count trip by trip. What business share do you want?</p>
                </div>
                <p className="wl-q">50%</p>
                <div className="wl-prop">
                  <strong>Proposed: claim range costs at a 50% business share</strong>
                  <span>Range fees, ammo, gear, memberships, range lunches and range mileage</span>
                  <span className="wl-chip wl-chip-on">Apply</span>
                </div>
                <p className="wl-cap">Result: deductions about 17% lower, claimed loss about 18% lower, and a note for the accountant.</p>
              </div>
            </figure>
          </div>
        </div>
      </section>

      <section id="tax" className="wl-sec wl-tax">
        <div className="wl-wrap">
          <p className="wl-step">6</p>
          <h2>Tax time, already done</h2>
          <p className="wl-lead">
            Because every charge is sorted and traced to its statement, PK Analyzer can hand your
            accountant a full year's package: business expenses by tax line, a trip-by-trip mileage log,
            and a list of the questions worth asking.
          </p>
          <div className="wl-grid">
            <figure className="wl-shot" aria-label="Mileage log">
              <div className="wl-shot-bar">Mileage log, 2026</div>
              <table>
                <thead>
                  <tr><th>Date</th><th>From</th><th>To</th><th>Miles</th></tr>
                </thead>
                <tbody>
                  <tr><td>Oct 28</td><td>Home <R w={7} /></td><td>Smokin Barrel, Simi Valley</td><td className="wl-num">35.0</td></tr>
                  <tr><td>Oct 28</td><td>Smokin Barrel, Simi Valley</td><td>Home <R w={7} /></td><td className="wl-num">35.0</td></tr>
                  <tr><td>Oct 29</td><td>Home <R w={7} /></td><td>Oak Tree Gun Club, Newhall</td><td className="wl-num">24.1</td></tr>
                  <tr><td>Oct 29</td><td>Oak Tree Gun Club, Newhall</td><td>Home <R w={7} /></td><td className="wl-num">23.1</td></tr>
                </tbody>
              </table>
              <p className="wl-cap">Built from range charges on the cards: 130 trips over two years, each leg a separate line.</p>
            </figure>
            <figure className="wl-shot" aria-label="Tax package summary">
              <div className="wl-shot-bar">Tax package, business expenses</div>
              <table>
                <thead>
                  <tr><th>Tax line</th><th className="wl-num">Deductible</th></tr>
                </thead>
                <tbody>
                  <tr><td>Advertising &amp; marketing</td><td className="wl-num"><R w={8} /></td></tr>
                  <tr><td>Contract labor (freelancers)</td><td className="wl-num"><R w={8} /></td></tr>
                  <tr><td>Software, AI tools &amp; subscriptions</td><td className="wl-num"><R w={8} /></td></tr>
                  <tr><td>Legal &amp; professional services</td><td className="wl-num"><R w={8} /></td></tr>
                  <tr><td>Vehicle: standard mileage</td><td className="wl-num"><R w={8} /></td></tr>
                  <tr className="wl-total"><td>Total business expenses</td><td className="wl-num"><R w={8} /></td></tr>
                </tbody>
              </table>
              <p className="wl-cap">
                2,720 transactions for the year, 22 ledger copies removed, 149 uncategorized charges
                moved to the right place, and every line traced to its card and statement.
              </p>
            </figure>
          </div>
        </div>
      </section>

      <section id="security" className="wl-sec wl-alt">
        <div className="wl-wrap">
          <p className="wl-step">7</p>
          <h2>How your data is protected</h2>
          <p className="wl-lead">
            Financial records deserve care. Here is exactly what protects yours, and who provides each part.
          </p>
          <div className="wl-sec-grid">
            <div className="wl-sec-card">
              <h3>Only you can see your records</h3>
              <p>Every table in the database has row-level security: rules inside the database itself that let a signed-in account read and change only its own transactions, categories and payee rules. Another account cannot see yours, even by mistake.</p>
            </div>
            <div className="wl-sec-card">
              <h3>Encrypted in storage and in transit</h3>
              <p>Your data is stored with Supabase, which encrypts it at rest with AES-256, the standard banks use. Every page and request travels over HTTPS (TLS), so nothing crosses the internet in plain text.</p>
            </div>
            <div className="wl-sec-card">
              <h3>Built on independently audited providers</h3>
              <p>Supabase (the database) and Vercel (the hosting) each hold a SOC 2 Type 2 report: an outside CPA firm checked their security controls over months, not just on one day. PK Analyzer runs on those providers; it does not hold its own SOC 2 report.</p>
            </div>
            <div className="wl-sec-card">
              <h3>No bank passwords, no card numbers</h3>
              <p>You upload statements you already have. PK Analyzer never asks for your bank login and never stores card numbers. The statement files themselves are not kept; only the transactions read from them are saved.</p>
            </div>
            <div className="wl-sec-card">
              <h3>AI that does not learn from your data</h3>
              <p>Statements that need reading, and questions you ask the assistant, go to Anthropic through its paid business service, whose terms bar training its models on customer content.</p>
            </div>
            <div className="wl-sec-card">
              <h3>Nothing changes without you</h3>
              <p>The assistant reads your records using your own sign-in, so the same database rules apply to it. It can only propose changes; your records change when you press Apply. Passwords are handled by Supabase sign-in and are never visible to PK Analyzer.</p>
            </div>
          </div>
        </div>
      </section>

      <section className="wl-end">
        <div className="wl-wrap">
          <h2>Stop sorting statements by hand.</h2>
          <p>PK Analyzer is in private use. Ask for access and we will set you up.</p>
          <div className="wl-cta">
            <a className="wl-btn" href="mailto:kmartin@pandkpublications.com?subject=PK%20Analyzer%20access">Request access</a>
            <Link to="/login" className="wl-btn wl-btn-ghost">Sign in</Link>
          </div>
          <p className="wl-note">
            The examples on this page are real data from the founder's account. Card numbers, names,
            addresses and private spending are blacked out or left out. PK Analyzer organizes records;
            it does not give tax advice.
          </p>
        </div>
      </section>

      <footer className="wl-foot">
        <div className="wl-wrap">PK Analyzer, a P&amp;K Publications LLC product</div>
      </footer>
    </div>
  )
}
