/**
 * The words of the in-app guide, with nothing of the browser in them.
 *
 * Kept apart from help.js so the same text can be read outside a page:
 * `npm run docs:manual` imports this file and prints the PDF manual from it,
 * which is why the guide and the manual cannot drift apart.
 *
 * Keep this in step with the screens. If a button is added or renamed in
 * app/js/screens/*.js, its line here belongs in the same change.
 */

/** The toolbar and row buttons that nearly every list screen shares. */
const SHARED = {
  id: 'shared',
  title: 'How every list works',
  intro:
    'Employees, Attendance, Leave, Recruitment, Onboarding, Payroll, Documents, '
    + 'Performance, Announcements and Tasks are all the same screen with different '
    + 'columns. Learn it once and you know all ten.',
  steps: [
    'Pick the screen you want from the menu down the left side. It is grouped into sections — People, Time & pay, Workplace, Reporting and Administration. Press a heading to open a section, press it again to hide it. People and Time & pay start open; the sections you leave open are remembered on this computer.',
    'Narrow the list with the search box and the drop-downs along the top.',
    'Use "+ Add…" on the right to create a record; a form opens and you fill it in.',
    'Use the buttons at the right-hand end of a row to work on that one record.',
    'Long lists are shown a page at a time — "Previous" and "Next" sit under the table, next to the record count.'
  ],
  buttons: [
    ['The section headings', 'Open and close a group of screens. A closed one shows how many screens are inside it, and the section holding the screen you are on opens itself.'],
    ['Search…', 'Types as you go and filters the list. It looks through names, numbers and the main text of each record.'],
    ['The drop-downs', 'Limit the list to one status, department, stage or similar. Choose the blank first option to clear it again.'],
    ['Show archived', 'Archived records are hidden by default. Tick this to see them alongside the rest.'],
    ['+ Add…', 'Opens a blank form to create a record. Nothing is saved until you press Create.'],
    ['Edit', 'Opens the same form filled in with the record, so you can correct it. Press Save changes.'],
    ['Archive', 'Hides the record from the normal lists but keeps it for reporting. Asks you to confirm, and can be undone with Restore.'],
    ['Restore', 'Brings an archived record back into the normal lists. Appears in place of Archive on archived rows.'],
    ['Delete', 'Removes the record permanently. This cannot be undone — archive instead unless you are certain. Only roles with delete permission see it.'],
    ['Previous / Next', 'Moves through a long list one page at a time.']
  ],
  notes: [
    'The lists keep themselves up to date. When a colleague adds or changes a record, it appears on your screen within a few seconds and "Updated" shows beside the record count — you never need to reload the page.',
    'A list will not refresh itself while you are in the middle of something. If a form is open or you are typing in the search box, it waits until you are finished.',
    'You only see the screens and buttons your role allows. If a button described here is missing, your role does not have that permission — that is not a fault.',
    'Every change you make is recorded in the audit trail with your name against it.'
  ]
};

const TOPICS = [
  {
    id: 'overview',
    title: 'Overview',
    intro: 'The first screen after signing in. A summary of where things stand today.',
    steps: [
      'Read the row of figures across the top: staff numbers, attendance today, leave waiting for a decision, open applicants, draft payroll rows, open tasks, employee requests and documents on file.',
      'Anything with a number above zero under "Leave awaiting decision" or "Employee requests" is work waiting for you.',
      'Below that: the latest announcements as employees see them, and recent activity from the audit trail.'
    ],
    buttons: [
      ['The figures', 'Read-only. Go to the matching screen in the left menu to act on them.']
    ]
  },
  {
    id: 'employees',
    title: 'Employees',
    intro: 'The staff directory, and the record everything else points at. An employee must exist here before they can have attendance, leave, payroll or documents.',
    steps: [
      'Press "+ Add employee" and fill in the form. Employee number, name, email, department and hire date are required.',
      'Set the Payroll category carefully. It decides how that person\'s pay is calculated. New categories are added under Compensation rules.',
      'Press "Departments" to add, rename or remove departments, and to tag several people with a department at once. Renaming a department moves everyone in it.',
      'Use "Reports to" to record who manages them.',
      'Press "View" on a row to see the full record on one page without opening the edit form.',
      'When someone leaves, change their Employment status (Resigned or Terminated), or Archive the record to take it out of the active lists.'
    ],
    buttons: [
      ['+ Add employee', 'Creates a new staff record.'],
      ['View', 'Shows everything held about that person, read-only: contact details, pay category, hire date, salary grade, leave balance, manager, emergency contact and HR notes.'],
      ['Edit', 'Change any of those details.'],
      ['Export CSV', 'Downloads the list as it is currently filtered, for a spreadsheet.']
    ],
    notes: [
      'Changing the payroll category changes how future payroll rows are calculated for that person.',
      'The "Paid" tag says how often that person is paid — weekly, every two weeks, or monthly. It decides which payroll run picks them up, so one payroll can pay some people weekly and others monthly. A new employee starts on the default set in Settings.'
    ]
  },
  {
    id: 'attendance',
    title: 'Attendance',
    intro: 'One record per employee per day. These hours feed straight into payroll, so accuracy here is what makes payroll right.',
    steps: [
      'Press "+ Add attendance", choose the employee and the date, then pick the clock-in and clock-out times.',
      'Set Status — Present, Late, Absent, Half Day, Holiday or Rest Day.',
      'Set the Work location — Work On Site or Work From Home. The two are paid at different rates, so this matters.',
      'Working hours and overtime fill themselves in as you set the times — you do not type them, and you cannot.',
      'Filter by status or location along the top to check a particular group.'
    ],
    buttons: [
      ['+ Add attendance', 'Records one day for one employee.'],
      ['Edit', 'Corrects a day that was entered wrongly.'],
      ['The status and location drop-downs', 'Show only late days, only absences, only work-from-home days, and so on.']
    ],
    notes: [
      'A day is eight paid hours. Anything past the eighth hour is counted as overtime instead, because payroll pays the two at different rates — so the two figures never overlap and an hour is never paid twice. 9:00 to 19:30 is 8 working hours and 2.5 overtime.',
      'A shift that crosses midnight is understood: clocking in at 22:00 and out at 06:00 is eight hours, not a mistake.',
      'Marking someone Absent sets both figures to zero, whatever the times say. A day recorded with no times at all keeps whatever figures it was given.',
      'The same rule runs again in the database, so the hours are identical whether the day came from this screen, from an employee clocking out in their portal, or from an import.',
      'The system allows only one live attendance record per employee per day; a second one for the same day is refused.'
    ]
  },
  {
    id: 'leave',
    title: 'Leave',
    intro: 'Leave requests, from both HR entry and the employee portal. Approving paid leave deducts the days from that employee\'s balance automatically.',
    steps: [
      'Requests sent from the portal arrive here as Pending.',
      'Press "Approve" or "Reject" on a pending row.',
      'Write a note for the employee in the box that opens — they see it — then confirm.',
      'To record leave on someone\'s behalf, press "+ Record leave" and fill in the type, dates and number of days.'
    ],
    buttons: [
      ['Approve', 'Grants the request. For paid leave types, the days come off the balance in the same step.'],
      ['Reject', 'Declines the request. The balance is untouched.'],
      ['+ Record leave', 'Enters leave for an employee who did not submit it themselves.']
    ],
    notes: ['Approve and Reject only appear while a request is Pending. A decision already made is shown as its status.']
  },
  {
    id: 'recruitment',
    title: 'Recruitment',
    intro: 'The hiring pipeline, from applicant to employee record.',
    steps: [
      'Press "+ Add applicant" with their name, contact details and the position.',
      'Move them along by editing the Stage: New Applicant, Screening, Interview, Assessment, Offered, Hired or Rejected.',
      'Record interview dates and notes on the same form.',
      'When they accept, press "Hire" on their row.',
      'The form that opens is pre-filled from the application — check the employee number, department and hire date, then press Create employee.'
    ],
    buttons: [
      ['+ Add applicant', 'Adds someone to the pipeline.'],
      ['Hire', 'Creates their employee record and marks the applicant as hired, in one step. Disappears once they are hired.'],
      ['The stage drop-down', 'Shows only applicants at one stage of the process.']
    ],
    notes: ['Hire does the work of going to the Employees screen and typing it all again — use it rather than creating the employee by hand.']
  },
  {
    id: 'onboarding',
    title: 'Onboarding',
    intro: 'A checklist per new joiner, so nothing is missed in their first weeks.',
    steps: [
      'Press "+ Start onboarding" and choose the employee and their start date.',
      'Name the owner — the person responsible for seeing it through.',
      'Tick tasks off as they are completed: documents, contract, account setup, orientation, policies.',
      'Set the status to Completed when everything is done.'
    ],
    buttons: [
      ['+ Start onboarding', 'Begins a checklist for one new joiner.'],
      ['Edit', 'Ticks tasks off and updates the status and notes.']
    ]
  },
  {
    id: 'payroll',
    title: 'Payroll',
    intro:
      'Pay is calculated by the system, not typed in. You supply the hours and the '
      + 'adjustments; rates, base pay, overtime and net pay are worked out from the '
      + 'compensation rules in force for that period.',
    steps: [
      'The Payroll screen lists payroll by batch: each generated period is one line, with how many people it pays and its totals. Click a batch to open it.',
      'To make a batch, press "Generate payroll". Choose who to pay — everyone, or just the people paid weekly, fortnightly or monthly — check the dates and the period label, and press Generate. The new batch opens when it is done.',
      'It creates one Draft row per employee, with the hours taken from the attendance already recorded. Everyone on the books gets a row, including people with no attendance in the period.',
      'Inside a batch you see everyone in it, its totals and its payslips. Press "Edit rows" to change one person: add a bonus, a deduction, or the SSS and PhilHealth contributions.',
      'Check the figures, then set each status: Draft → Ready → Sent to Finance → Paid.',
      'Press "Release" on a row to let that employee see their payslip in their portal.',
      'Press "Print totals" to print every batch shown, with the grand total.'
    ],
    buttons: [
      ['A batch line', 'Opens that batch: everyone in it, its register and its payslips.'],
      ['Generate payroll', 'Builds the Draft rows for a period — a new batch. Pick a cadence to pay only the people tagged with it. Anyone who already has a row for the period is left alone, so pressing it twice changes nothing. Afterwards it opens the batch.'],
      ['Print totals', 'Prints the batch list: each batch with its employees, gross, deductions and net, and the total of them all. Search first to print only some.'],
      ['Individual rows', 'Every person’s row across all batches, for editing one at a time.'],
      ['Edit rows (inside a batch)', 'The rows of that batch only, to edit, release or archive.'],
      ['Auto-generate: On / Off', 'Switches automatic generation. On, every finished period is built for you while the system is in use; off, periods wait for "Generate payroll". It is the same switch as Settings → Payroll schedule, so it needs permission to change settings.'],
      ['+ Add payroll row', 'On the rows screen: creates one row by hand, for a person or a case the generator does not cover.'],
      ['Release', 'Publishes the payslip to the employee\'s own portal. The row has to be Ready, Sent to Finance or Paid first.'],
      ['Withdraw', 'Takes a released payslip back out of the portal.'],
      ['The totals line', 'On the rows screen: base, overtime and net for everything in view — it follows your filters.']
    ],
    notes: [
      'Each employee is tagged on their own record with how often they are paid — weekly, every two weeks, or monthly. A generation run pays only the people on the cadence you choose, so weekly and monthly staff can sit in the same payroll without colliding.',
      'Payroll can also generate itself. Press "Auto-generate" on this screen, or switch "Generate each period automatically" on in Settings → Payroll schedule — they are the same setting — and a finished period is closed off while someone is using the system, after the waiting days set there. There is nothing to schedule and nothing to remember. It only ever creates Draft rows, so nothing is released or paid without someone doing it.',
      'For a person on a fixed amount, the last amount they were paid is carried forward into the new row, so the usual case needs no typing.',
      'You cannot type a net pay figure. If an amount looks wrong, the cause is the hours, the category or the rate version — not the row.',
      'A released payslip keeps the figures it was released with, even if something is recalculated later.'
    ]
  },
  {
    id: 'payroll-report',
    title: 'Payroll batch',
    intro:
      'One period laid out as a payroll register — everyone paid in it, what each was paid and why, '
      + 'the totals, and lines to sign. It reads the payroll rows and changes nothing.',
    steps: [
      'Click a batch on the Payroll screen, or generate one: you are brought here when it finishes.',
      'Pick the period at the top right. Only periods that have payroll are offered, newest first.',
      'Check the figures. Net pay is base pay + overtime + bonus − deductions − contributions.',
      'Press "Print". The register prints in landscape, without the menus and buttons, with the column headings repeated on every page.',
      'For payslips, press "Payslips" to see one per employee, then "Print payslips": each prints upright on a page of its own. To print one person only, press "Payslip" on their line in the register, or pick them from the employee list.'
    ],
    buttons: [
      ['Period', 'Which payroll period to show.'],
      ['‹ All batches', 'Back to the list of batches on the Payroll screen.'],
      ['Edit rows', 'The rows of this batch, to change, release or archive one person at a time.'],
      ['Payslips', 'Shows a payslip for every employee in the period: earnings, deductions and net pay, with lines to sign.'],
      ['Payslip (on a line)', 'Opens that one employee’s payslip on its own, ready to print.'],
      ['Register', 'From the payslips, back to the payroll register.'],
      ['Print', 'Prints the register, or saves it as a PDF from the print dialog.']
    ],
    notes: [
      'To correct a figure, change the row on the Payroll screen; the results follow straight away.',
      'Archived rows are not included.',
      'A payslip whose row is still Draft or On Hold is printed with a "not final" banner, so nobody mistakes it for the final figures.'
    ]
  },
  {
    id: 'payroll-rules',
    title: 'Compensation rules',
    intro: 'The rates payroll is calculated from. They are dated: each version applies to the periods from its start date onward, so old payroll stays correct.',
    steps: [
      'The panel at the top shows every pay category and the rates currently in force.',
      'To add your own category, press "+ New pay category": name it, choose whether it is paid by the hour, by the day or a fixed amount, then set its rates. It can then be chosen on an employee.',
      'To change rates from a date onward, press "+ New rate version". To correct a mistake in a version, press Edit on it.',
      'Add a note saying why it changed. Save.'
    ],
    buttons: [
      ['+ New pay category', 'Creates a category with its own name, pay method and rates. Regular cannot be removed; any other category can be taken out of a version once nobody is in it.'],
      ['Edit', 'Corrects a version in place. Live payroll in the periods it covers is recalculated.'],
      ['+ New rate version', 'Adds a rate set that applies from a chosen date forward. The previous version stays and keeps covering earlier periods.'],
      ['Delete', 'Removes a rate version. Payroll in periods it covered is recalculated using the version before it — so use this only to undo a mistake.']
    ],
    notes: ['This screen changes what everyone is paid. It is usually restricted to the HR Administrator.']
  },
  {
    id: 'documents',
    title: 'Documents',
    intro: 'Contracts, IDs, certificates and policies. Files are held privately — a download link is generated when you ask for it and expires shortly after.',
    steps: [
      'Press "Upload file" to add a file and its record together.',
      'Or press "+ Add document record" to track a document that has no file attached.',
      'Link it to an employee, or leave that blank for a company-wide document such as a policy.',
      'Set an expiry date on anything that has to be renewed — contracts, IDs, certificates. These then appear on the Reports screen as they come due.',
      'Press "Download" on a row to open the file.'
    ],
    buttons: [
      ['Upload file', 'Chooses a file from your computer and stores it against a document record.'],
      ['+ Add document record', 'Records that a document exists without attaching a file.'],
      ['Download', 'Opens the stored file through a short-lived private link. Only shown when a file is attached.']
    ]
  },
  {
    id: 'performance',
    title: 'Performance',
    intro: 'Review cycles and their outcomes.',
    steps: [
      'Press "+ Add review", choose the employee and the period, such as 2026-H1.',
      'Record the reviewer, the goals set and how many were met.',
      'Keep the status at Scheduled or In Progress while the review is running.',
      'Set it to Completed only when it is final.'
    ],
    buttons: [
      ['+ Add review', 'Starts a review record.'],
      ['Edit', 'Updates the score, the goals and the status.']
    ],
    notes: ['The employee sees their review in their portal once, and only once, it is marked Completed.']
  },
  {
    id: 'announcements',
    title: 'Announcements',
    intro: 'Notices for staff. A published announcement appears in every employee\'s portal on its publish date.',
    steps: [
      'Press "+ New announcement" and write the title and the message.',
      'Choose the audience — all departments, or one department.',
      'Set the publish date.',
      'Leave the status as Draft while you are still writing; set it to Published to send it out.'
    ],
    buttons: [
      ['+ New announcement', 'Writes a notice.'],
      ['Edit', 'Changes the wording, or switches between Draft and Published.']
    ],
    notes: ['Draft announcements are not visible to employees. Only Published ones are.']
  },
  {
    id: 'tasks',
    title: 'Tasks',
    intro: 'HR\'s own work list. A task pointed at an employee also shows up in that employee\'s portal.',
    steps: [
      'Press "+ Add task" with a title, who it is assigned to, a priority and a due date.',
      'Link it to an employee if the task concerns one — they will see it.',
      'Move the status along as the work progresses.',
      'Filter by status or priority to see what is urgent.'
    ],
    buttons: [
      ['+ Add task', 'Creates a work item.'],
      ['Edit', 'Reassigns it, changes the due date, or moves the status.']
    ]
  },
  {
    id: 'requests',
    title: 'Employee requests',
    intro: 'Anything staff send in from their own portal: attendance corrections, HR inquiries, document requests, schedule and profile changes.',
    steps: [
      'New requests arrive as Pending.',
      'Read the details in the row.',
      'Press "Approve" or "Reject".',
      'Write the reply the employee will see, then confirm.'
    ],
    buttons: [
      ['Approve', 'Accepts the request and sends your reply back to the employee.'],
      ['Reject', 'Declines it, with your reply.']
    ],
    notes: ['Approving an attendance correction does not change the attendance record itself — make that change on the Attendance screen.']
  },
  {
    id: 'reports',
    title: 'Reports',
    intro: 'Figures pulled straight from the database: headcount, attendance, payroll totals, leave use, the recruitment funnel and documents coming up for expiry.',
    steps: [
      'Read down the page — each panel is one report.',
      '"Documents expiring within 60 days" is the one to check regularly; it is how renewals are caught in time.',
      'The time the figures were generated is shown at the top.'
    ],
    buttons: [
      ['The panels', 'Read-only. They reflect the same permissions as the rest of the system, so you only see what your role may see.']
    ]
  },
  {
    id: 'accounts',
    title: 'Accounts',
    intro: 'Who can sign in, as what role, and for which employee. Usually restricted to the HR Administrator.',
    steps: [
      'Press "+ New account" to create a sign-in.',
      'Give it a username — that is what the person types at sign-in — an email address, a full name and a role.',
      'An Employee portal account must be linked to an employee record; other roles need not be.',
      'Set an initial password and leave "Require a password change at next sign-in" ticked.',
      'Hand the username and password over in person or through a channel you trust.'
    ],
    buttons: [
      ['+ New account', 'Creates the sign-in and the profile together.'],
      ['Edit', 'Changes the username, name, role, status or linked employee record.'],
      ['Set password', 'Sets a new password and signs that account out everywhere.'],
      ['Disable / Enable', 'Blocks or restores access without deleting anything.'],
      ['Sign out', 'Ends that account\'s open sessions on every device, leaving the account itself alone.']
    ],
    notes: [
      'Changing a role or a status signs that account out immediately — that is deliberate.',
      'You cannot change your own role or status, and the last active HR Administrator cannot be demoted. Both rules exist so nobody can lock the organisation out of its own system.'
    ]
  },
  {
    id: 'security',
    title: 'Security',
    intro: 'What is being enforced, and anything worth a look: lockouts, rejected requests, recent sign-in attempts.',
    steps: [
      'The score at the top drops when there are open findings or accounts needing attention.',
      'Read "Findings" and press "Resolve" on each once you have dealt with it.',
      '"Recent sign-in attempts" covers the last seven days — repeated failures against one account are worth asking about.'
    ],
    buttons: [
      ['Resolve', 'Marks a finding as dealt with. It stays on the record; it stops counting against the score.']
    ]
  },
  {
    id: 'audit',
    title: 'Audit trail',
    intro: 'Every change made in the system, with who made it and when. It cannot be edited or deleted by anyone, including an administrator.',
    steps: [
      'Filter by account to see one person\'s activity.',
      'Use Previous and Next to work back through time.',
      'This is the record to consult when you need to know who changed something, and when.'
    ],
    buttons: [
      ['Filter by account', 'Narrows the trail to one person.'],
      ['Previous / Next', 'Moves through the history a page at a time.']
    ]
  },
  {
    id: 'settings',
    title: 'Settings',
    intro: 'Company details, the lists that fill the drop-downs elsewhere, and the security policy in force.',
    steps: [
      'Press "Edit company" to set the organisation\'s details.',
      'Press "Edit list" beside departments, employment statuses or leave types to change what the drop-downs on other screens offer.',
      'The security policy panel shows what is actually enforced — it is not a set of switches.'
    ],
    buttons: [
      ['Edit company', 'Sets the legal name and organisation details used across the system.'],
      ['Edit schedule', 'Sets how long a payroll period is, how long to wait after it ends before building the rows, and whether finished periods are generated automatically.'],
      ['Edit list', 'Changes one of the drop-down lists used elsewhere.'],
      ['Reset module', 'Deletes every record in one module. You must type the module name to confirm, and it is written to the audit trail. HR Administrator only.']
    ],
    notes: [
      'The payroll schedule sets the DEFAULT pay period a new employee is given. An individual is changed on their own record, under "Paid", so one company can pay some people weekly and others monthly.',
      'With automatic generation switched on, each cadence is closed off on its own: a week ends for the weekly staff while the monthly people are still mid-period. It creates Draft rows only — nothing is released or paid without someone doing it.',
      'The generation happens while the system is being used, not on a timer at night. If nobody opens it for a week, nothing is generated for that week and the whole backlog is closed off the moment someone signs in — no period is ever skipped. "Last checked" and "Last generated" on this card show it working.',
      'Resetting a module cannot be undone. It is there for clearing test data before real records go in, and for almost nothing else.'
    ]
  }
];

/** Your own account, the buttons at the top right. */
const ACCOUNT_TOPIC = {
  id: 'account',
  title: 'Your account',
  intro: 'The buttons beside your name, at the top right of every screen.',
  steps: [
    'Press "Password" to change your own password. You need your current one, and your other devices are signed out.',
    'Press "Sessions" to see where this account is signed in.',
    'Press "Sign out" when you are done, especially on a shared computer.'
  ],
  buttons: [
    ['?', 'Opens this guide, at whichever screen you are on.'],
    ['Password', 'Changes your own password. At least 10 characters, with upper and lower case, a number and a symbol.'],
    ['Sessions', 'Lists the devices signed in to your account, with the address and when each started.'],
    ['Sign out', 'Ends this session and returns to the sign-in page.']
  ],
  notes: ['If you were given a temporary password, the system asks you to choose your own before letting you work.']
};

/** Shared basics first, then one topic per screen, then your own account. */
export const HELP_TOPICS = [SHARED, ...TOPICS, ACCOUNT_TOPIC];

/** Only the topics for screens this person's role can actually open. */
export const MODULE_FOR = {
  employees: 'employees', attendance: 'attendance', leave: 'leave',
  recruitment: 'applicants', onboarding: 'onboarding', payroll: 'payroll',
  'payroll-rules': 'payroll_rules', documents: 'documents', performance: 'performance',
  announcements: 'announcements', tasks: 'tasks', requests: 'portal_requests',
  reports: 'reports', accounts: 'accounts', security: 'security',
  audit: 'audit', settings: 'settings'
};

