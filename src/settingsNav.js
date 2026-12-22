// ============================================================
// OFFICER SETTINGS — the map of every settings page
// ============================================================
//
// The Settings tab opens on a grouped, searchable list of these pages and
// shows one page at a time (officer-roster-view-supabase.jsx wraps each
// page's content in <SettingsPanel id="…">). The groups follow the order a
// department is set up and a roster is built and sent out:
//   set up the department → staff → the work to roster → rules →
//   build or bring in rosters → output and pay → reports.
// Day-to-day roster design itself happens on the Calendar, Planner and
// Day tabs, not here.
//
// To add a page: add an entry here, then wrap its content in
// <SettingsPanel id="the-id"> inside the Settings tab. Two panels with the
// same id show together on one page (Pay variations has its setup and its
// report).
//
// `when` names a condition the Settings tab passes in (see
// visibleSections); a page whose condition is false is left out.

export const SETTINGS_GROUPS = [
  {
    id: 'department',
    title: 'Department set-up',
    sections: [
      { id: 'department-details', title: 'Department details', description: 'Pay centre number for the payroll export.', keywords: 'pay centre payroll number header' },
      { id: 'session-times', title: 'Session times', description: 'Where Morning, Afternoon and Night start and end, for the Day view and coffee orders.', keywords: 'morning afternoon night am pm boundaries coffee allocations' },
      { id: 'locations', title: 'Locations', description: 'Theatres, clinics and wards, their default hours, supervision and senior-and-junior rules.', keywords: 'theatre ward clinic site place hours supervision requires both' },
      { id: 'activities', title: 'Activities', description: 'Kinds of work (ED, Anaesthetics, Clinic), their short codes and required skills.', keywords: 'activity specialty abbreviation code fortnight skills' },
    ],
  },
  {
    id: 'staff',
    title: 'Staff',
    sections: [
      { id: 'staff-availability', title: 'Staff and availability', description: 'Add or edit staff, FTE, leaving dates, skills, the activities each person can be offered, coffee order and leave days.', keywords: 'staff people doctors fte availability leave days add staff leaving activity activities restrictions what each person does profiles coffee order email' },
      { id: 'leave-requests', title: 'Leave requests', description: 'Approve or decline the leave staff ask for, and set hard and soft limits on how many can be away at once.', keywords: 'leave annual approve decline requests calendar limits hard soft senior junior max on leave' },
      { id: 'staff-accounts', title: 'Staff accounts', description: 'Invites, sign-in and one-time passwords.', keywords: 'invite login sign in password account email reinvite one-time' },
      { id: 'ranks', title: 'Ranks', description: 'Grades, who needs supervision, senior offers and how many can be on leave at once.', keywords: 'rank grade senior junior supervision registrar smo consultant leave limit max on leave' },
      // Leave limits (hard and soft, by rank and for all senior or junior
      // staff) live inside the Leave requests page, under Leave limits.
      { id: 'advanced-skills', title: 'Advanced skills', description: 'Skills to tag staff with and require on an activity or on call.', keywords: 'advanced skill ast anaesthetics endoscopy filter specialty' },
      // "What each person does" (activities each person can be offered,
      // coffee order) is now part of Staff and availability.
    ],
  },
  {
    id: 'work',
    title: 'Work to roster',
    sections: [
      { id: 'jobs', title: 'Jobs (Planner)', description: 'The Planner palette: location, activity, hours and places each job needs.', keywords: 'jobs planner palette places convert job types' },
      { id: 'duty-types', title: 'On-call and duty types', description: 'On-call slots for the Day view, their hours, skills and linked shifts.', keywords: 'duty types on call oncall first second tox paeds linked shifts' },
      { id: 'meetings', title: 'Meetings', description: 'Teaching and other meetings, with reminders.', keywords: 'meetings teaching education reminders' },
      { id: 'leave-types', title: 'Leave types', description: 'Leave codes, and which ones count towards a rank’s leave places.', keywords: 'leave types codes al lsl annual cap counts' },
    ],
  },
  {
    id: 'rules',
    title: 'Rules',
    sections: [
      { id: 'shift-pattern-rules', title: 'Shift pattern rules', description: 'Shift combinations to block or warn about, used when booking and in Suggest.', keywords: 'pattern rules block warn fatigue nights in a row' },
    ],
  },
  {
    id: 'build',
    title: 'Build or bring in rosters',
    sections: [
      { id: 'week-templates', title: 'Week templates', description: 'Saved weeks the Calendar and Planner can apply. Make one with Save week as template on the Planner; view or delete them here.', keywords: 'week template standard week apply save planner' },
      { id: 'excel-import', title: 'Excel roster import', description: 'Bring in a roster workbook and map its codes and staff.', keywords: 'import excel xlsx upload workbook map codes tully gastro mareeba rfds ed' },
    ],
  },
  {
    id: 'output',
    title: 'Output and pay',
    sections: [
      { id: 'excel-export', title: 'Excel roster export', description: 'Download the roster and payroll workbook.', keywords: 'export excel download payroll workbook output' },
      { id: 'pay-variations', title: 'Pay variations', description: 'Where variations go, who can be called in, and the variations report.', keywords: 'pay variations overtime callbacks called in eso email report' },
    ],
  },
  {
    id: 'reports',
    title: 'Reports',
    sections: [
      { id: 'case-mix', title: 'Case mix report', description: 'Who did what kind of work.', keywords: 'case mix report activity hours' },
      { id: 'fairness', title: 'On-call and weekend fairness', description: 'How on calls and weekends are shared out.', keywords: 'fairness on call weekend share equity' },
      { id: 'fte-allocation', title: 'FTE allocation', description: 'SMO and non-SMO FTE rostered per pay fortnight, with a Word or PDF report.', keywords: 'fte allocation smo non-smo locum pay fortnight report word pdf export' },
      { id: 'business-case', title: 'Business case', description: 'Figures for a staffing business case.', keywords: 'business case report staffing' },
      { id: 'rule-violations', title: 'Rule violations', description: 'ED roster rules that were broken.', keywords: 'rule violations ed compliance', when: 'edRules' },
    ],
  },
  {
    id: 'staff-app',
    title: 'Staff app',
    sections: [
      { id: 'phone-book', title: 'Phone book and coffee', description: 'Critical numbers, the phone book, the coffee place and coffee tab.', keywords: 'phone book numbers critical retrieval coffee place tab' },
    ],
  },
  {
    id: 'account',
    title: 'My account',
    sections: [
      { id: 'my-account', title: 'My account', description: 'Your notifications, password and two-step sign-in.', keywords: 'password 2fa two factor notifications my account security' },
    ],
  },
  {
    id: 'advanced',
    title: 'Advanced',
    sections: [
      { id: 'shifts', title: 'Shifts', description: 'Start and end times behind every booking. Most are made for you when you set hours in the Planner, a job or an import.', keywords: 'shifts shift times full day day off session' },
    ],
  },
];

// Every section, flat, with its group title.
export function allSections(groups = SETTINGS_GROUPS) {
  return groups.flatMap(g => g.sections.map(s => ({ ...s, groupId: g.id, groupTitle: g.title })));
}

export function findSection(id, groups = SETTINGS_GROUPS) {
  return allSections(groups).find(s => s.id === id) || null;
}

// Groups with only the sections whose `when` condition holds, and that
// match the search text (every word must appear in the title, description,
// keywords or group title). Empty groups are dropped.
export function visibleSections(conditions = {}, query = '', groups = SETTINGS_GROUPS) {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  return groups
    .map(g => ({
      ...g,
      sections: g.sections.filter(s => {
        if (s.when && !conditions[s.when]) return false;
        if (!words.length) return true;
        const text = `${s.title} ${s.description} ${s.keywords || ''} ${g.title}`.toLowerCase();
        return words.every(w => text.includes(w));
      }),
    }))
    .filter(g => g.sections.length > 0);
}
