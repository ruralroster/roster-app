import { BookOpen } from 'lucide-react';
import HelpVideoLink from './HelpVideoLink';
import CollapsibleSection from './CollapsibleSection';

// Settings -> Walkthrough. A plain-English tour of every staff-facing
// screen, for people who are new or just haven't found a feature yet.
// Keep this in sync with staffRosterView.jsx when a staff-facing feature
// changes — it's the only place this app explains itself.
export default function StaffWalkthrough() {
  return (
    <div>
      <div className="bg-white rounded-lg shadow-sm p-6 mb-6 flex items-start gap-3">
        <BookOpen size={22} className="text-blue-600 flex-shrink-0 mt-0.5" />
        <div>
          <p className="text-sm font-semibold text-gray-900 mb-1">How this app works</p>
          <p className="text-sm text-gray-600">
            Tap a section below to expand it. This covers everything in the bottom bar — Day, Week, Phone Book, Variation and Settings — plus Search, Coffee and Export.
          </p>
        </div>
      </div>

      <CollapsibleSection title="Day — today's roster" defaultOpen>
        <ul className="list-disc list-inside space-y-2 text-sm text-gray-700">
          <li>Shows one date at a time. Use the arrows next to the date to move a day at a time, or the small date field underneath to jump straight to any date. <HelpVideoLink id="day-and-week" className="ml-1" /></li>
          <li><span className="font-semibold">On-Call</span> — who's covering each on-call role that day. Yours is highlighted with a "You" tag.</li>
          <li>Visiting surgeons and district doctors booked from DR App are listed too, labelled with their role (e.g. "Consultant · DR App"). They aren't staff here, so tapping their name doesn't open a profile.</li>
          <li><span className="font-semibold">My allocations for today</span> — a quick list of your own assignments. Tap one to see who else is rostered at that same location for that session.</li>
          <li><span className="font-semibold">Morning / Afternoon / Night</span> — the whole department's roster for that session, grouped by location. Your own rows are highlighted in blue. Tap a section header to expand or collapse it.</li>
          <li>Tap any colleague's name, anywhere in the app, to open their details — their phone number (if they've added one) and a star button to pin them to your Week tab. This popup is the same one everywhere, so starring works from Day, Phone Book or Search — not just here. <HelpVideoLink id="tap-a-name" className="ml-1" /></li>
        </ul>
      </CollapsibleSection>

      <CollapsibleSection title="Week — your week, and starred colleagues">
        <ul className="list-disc list-inside space-y-2 text-sm text-gray-700">
          <li>One card per day showing everything you're rostered for that week. Use the arrows, or the date field, to move week to week. Phone Book shares this same week — moving one moves the other. <HelpVideoLink id="day-and-week" className="ml-1" /></li>
          <li><span className="font-semibold">Starred Colleagues</span> — star someone from their detail popup and they'll show up here, up to 10 people. Tap a colleague's name to expand their own week underneath yours. <HelpVideoLink id="tap-a-name" className="ml-1" /></li>
          <li><span className="font-semibold">Crossover</span> — tap the purple Crossover button next to a starred colleague to compare your weeks side by side. Each day is marked <span className="font-semibold text-green-700">Work</span> if you're both rostered on, or <span className="font-semibold text-gray-600">Off</span> if neither of you has a shift that day — handy for planning something together. Note "Off" just means no rostered shift, not confirmed leave. Use the arrows inside the Crossover popup to check other weeks; it moves independently of the Week tab's own navigation. <HelpVideoLink id="tap-a-name" className="ml-1" /></li>
        </ul>
      </CollapsibleSection>

      <CollapsibleSection title="Phone Book — on-call roster & contact numbers">
        <ul className="list-disc list-inside space-y-2 text-sm text-gray-700">
          <li>Grouped by on-call role, one section per role, for the selected week — move week to week with the arrows (shared with the Week tab, see above).</li>
          <li>Tap a name to see their number and star them from the same popup used elsewhere.</li>
          <li>Below the roster, a <span className="font-semibold">Phone Book</span> section lists other numbers your officers have added (e.g. departments outside the roster) — tap one to call it directly.</li>
        </ul>
      </CollapsibleSection>

      <CollapsibleSection title="Variation — callbacks & overtime, pick up shifts, notify sick">
        <ul className="list-disc list-inside space-y-2 text-sm text-gray-700">
          <li><span className="font-semibold">Variations</span> sits at the top of Variation when you can claim one. You get a <span className="font-semibold">Callback</span> button for each on-call slot you're on right now (e.g. ED and Anaesthetics as separate buttons). You also get an <span className="font-semibold">Overtime</span> button from 30 minutes before your rostered shift ends until 4 hours after. Tap it when the call or the overtime starts. A timer runs, saved on the server, so it keeps going if you close the app. Tap <span className="font-semibold">Complete</span> when you're done. Under 15 minutes asks whether to record it; anything longer is recorded automatically. You can then enter an MRN or the patient's name, and tap Add another patient for more, up to 10. This is only downloaded to your phone as a text file and is never stored by the app. Afterwards a fatigue notice shows for 10 seconds with the time you shouldn't come back before, 10 hours after you finished.</li>
          <li>Forgot to time a callback? For 24 hours after your on-call ends, Variations shows <span className="font-semibold">Add a callback you didn't time</span>. Pick the on-call if you had more than one, enter the date and the start and stop times (a stop earlier than the start means it ran past midnight), then add the patient and email the ESO as usual. The call has to have started while you were on call and can't overlap another variation. Officers see it marked <span className="font-semibold">entered afterwards</span>.</li>
          <li><span className="font-semibold">My Variations</span> (just below the Variations buttons, above Notify Sick) lists your recorded callbacks and overtime for your payroll variation form. Tap the pencil to correct a start or finish time; officers see that the times were edited. Download them, then delete them once submitted. Officers can see the times and type, but never patient details.</li>
          <li><span className="font-semibold">Notify Sick</span> tells your officer you can't make a shift. It opens 12 hours before a shift you're rostered on (8pm for an 8am start); for anything further ahead, talk to your officer about leave. It opens a message you can edit, showing who'll get it: the rostering officer (emailed straight away), whoever's on call for ED right now (a phone notification straight away, and again at 07:30), and the 08:00 ED consultant on the day of your shift (a phone notification at 07:30 that day). They all see it as a pop-up too when they next open the app. Tapping Send asks you to confirm first, so it can't go by accident. Once sent, you'll see when your officer has acknowledged it. Better after all, or sent it by mistake? Tap Undo sick call there (up to the day after the shift) and everyone it went to is told you're no longer off sick. There's no notification when they acknowledge it, so check back here. <HelpVideoLink id="notify-sick" className="ml-1" /></li>
          <li><span className="font-semibold">Available Shifts</span> opens as a 4-week calendar: <span className="font-semibold">purple</span> days have a shift you could volunteer for, <span className="font-semibold">amber</span> days a colleague's shift up for swap that you could take, and ✓ marks days you've already asked. Tap a day to see its shifts, or tap <span className="font-semibold">List</span> to see them all. Volunteering is preferred. A swap (DR App doctors only, same site) means picking one of your shifts on a day they can work to give them in return; the officer approves it, and <span className="font-semibold">Withdraw offer</span> takes it back until then. The calendar lists shifts an officer has offered for volunteering that you're eligible for, however far ahead. An empty slot only appears once an officer offers it. You're emailed when one comes up, and can turn on phone notifications in Settings → Notifications (on iPhone, add Rstar to your Home Screen first). An offer marked <span className="font-semibold">Service disruption</span> means the service closes if nobody takes it. Tap Volunteer to send a request. It needs an officer's approval, and you'll see "Request Sent" once it's in. Changed your mind? Tap <span className="font-semibold">Withdraw request</span> any time before an officer approves it.</li>
          <li>You're eligible if you're senior enough, hold any Advanced Skill the activity needs, haven't restricted yourself from it, and are marked <span className="font-semibold">Available</span> that date in Settings → Availability. A registrar shift is open to consultants too. If you're senior, a <span className="font-semibold">Hide registrar shifts</span> toggle trims the list to the ones that need a consultant.</li>
          <li><span className="font-semibold">Swap a shift (DR App)</span> comes last, collapsed, if you're also a DR App doctor; tap its heading to open it. Tap <span className="font-semibold">Offer for swap</span> on a shift you can't do and tick at least one day or night of that pay fortnight you could work in return. It goes on DR App's swap marketplace, where a doctor swaps one of theirs for it (always one for one, so your shifts in the fortnight stay the same); your officer approves the swap. You still work it unless a swap is approved.</li>
          <li>If you're on call, or the consultant for tomorrow morning, when someone else calls in sick, their message pops up the next time you open the app. Tap Dismiss once you've read it. If you're on call, it also comes as a phone notification on any device you've turned them on for in Settings → Notifications.</li>
        </ul>
      </CollapsibleSection>

      <CollapsibleSection title="Search, Coffee & Export — the bottom-bar shortcuts">
        <ul className="list-disc list-inside space-y-2 text-sm text-gray-700">
          <li><span className="font-semibold">Search</span> finds any staff member by name — opens the same detail popup used everywhere else, so you can call or star them from there. <HelpVideoLink id="tap-a-name" className="ml-1" /></li>
          <li><span className="font-semibold">Coffee</span> shows everyone rostered today who's set a coffee preference (see Settings below), grouped into one order you can copy or text straight to your department's coffee place, if one's configured. Tap <span className="font-semibold">Text order</span>, then choose <span className="font-semibold">Pick up 10:25</span> or <span className="font-semibold">Delivery 10:30</span>, and the message is written to match. Filter by Morning/Afternoon/Night with the checkboxes at the top. Untick someone's row to leave them off today's order, or use "Add someone not on the roster" at the bottom for a locum or visitor's coffee. Both stick for the rest of the day — anyone else who opens Coffee today sees the same adjusted list — but reset the next day. <HelpVideoLink id="settings" className="ml-1" /></li>
          <li><span className="font-semibold">Export</span> lists every upcoming week (up to 26 ahead) that has something rostered for you, all ticked to start with. Untick any you don't want, then export to download one calendar file (.ics) with your shifts and on-call duties. Open it on your phone to add them to your calendar app.</li>
        </ul>
      </CollapsibleSection>

      <CollapsibleSection title="Settings — your profile, availability & security">
        <ul className="list-disc list-inside space-y-2 text-sm text-gray-700">
          <li><span className="font-semibold">Profile</span> — your name and rank (set by an officer), plus your email and phone, which you can edit yourself (tap the value to edit it). Changing your email here also updates the address you sign in with, so double-check it before saving. Under your phone, <span className="font-semibold">Birthday notification</span> is optional: give just the day and month (and tick dairy free or gluten free if that applies, so the cake's right), and on your birthday whoever does the coffee order gets a little pop-up with your name (and you get a happy birthday from Rstar). Nobody can look your birthday up. <HelpVideoLink id="settings" className="ml-1" /></li>
          <li><span className="font-semibold">Restrictions</span> — tick anything you're not able to do, so officers don't roster you onto it by mistake. This also filters which Available Shifts you're offered in Variation.</li>
          <li><span className="font-semibold">Coffee</span> — set your standing coffee and milk order once; it's used whenever the Coffee shortcut compiles an order for a day you're working, not something you re-enter each time. Tick <span className="font-semibold">Xtra shot</span> if you want one. Espresso and Long Black are locked to no milk automatically. <HelpVideoLink id="settings" className="ml-1" /></li>
          <li><span className="font-semibold">Availability</span> — tap a date to cycle it: grey (not set) → green (available) → red (unavailable) → dark grey (unavailable, working elsewhere) → back to grey. Changes save immediately. To this app red and dark grey both mean unavailable. In DR App, the district app, a red day (leave, a day off) is still open to district shifts in case you'd like to pick one up, but a dark grey day isn't. New accounts start out available every day, so you mostly just need to mark the days you can't work. If you haven't marked enough available days for your FTE, a banner here will tell you.</li>
          <li><span className="font-semibold">Notifications</span> — turn on phone notifications for this device (on iPhone, add Rstar to your Home Screen first), choose whether you're emailed, and tap <span className="font-semibold">Send me a test</span> to check it works. <HelpVideoLink id="notifications-test" className="ml-1" /></li>
          <li><span className="font-semibold">Security</span> — change your password any time, and optionally turn on two-factor authentication (a 6-digit code from an authenticator app) for extra protection at sign-in.</li>
        </ul>
      </CollapsibleSection>
    </div>
  );
}
