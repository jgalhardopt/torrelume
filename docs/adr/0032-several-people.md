# ADR-0032: several people in one install

Status: accepted, December 2026. Contract: docs/01 §9.25 to §9.29.

## Context

The app had one owner and nobody else. A small agency, or a company with departments, wants up to about ten people in the same install, each
with their own sign-in, seeing some projects and only some kinds of information in them. What a project is worth is the most sensitive part.

## Decision

### D1. The owner stays what they are; other people are added beside

One owner per install, as before: `is_admin()` keeps its meaning and no existing policy changes. Other people get `profiles.role = 'member'`
and policies of their own next to the owner's. While nobody was let in, those policies match nobody.

### D2. A project has a base and four parts; each part is closed, read or write

| Part | What is in it |
| --- | --- |
| **Base** (comes with any access) | name, summary, context, goals, phase, cover, tags |
| **Work** | tasks, comments and history, files on tasks, agents' questions, dates in the calendar |
| **Documents** | notes, reports, links, repositories |
| **Clients** | the project's contacts and organizations, conversations, transcripts |
| **Money** | value, income, cost, and the notes and reports filed under Money |

Calendar dates are read-only for other people, because changing one mails an invitation. A contact is one card for all projects: whoever has
Clients on a project it is in sees the whole card. Every other table is the owner's: mail, mandates, keys, audit, spending, settings, calls.
A closed part says so on screen, never "0 tasks".

### D3. Access is a grant; roles are only shortcuts that fill one in

A grant is for one person or one department, on one project or on every project, with a level for each part and a mark for whoever leads
the project (may edit the base). Grants add up and the strongest wins; there is no "deny". The roles lead, team, accounts and reader fill a
grant in. No role but accounts opens Money, and team does not get Clients.

### D4. Departments

A person may be in several. Joining or leaving one changes access at once.

### D5. Money lives apart

The agreed value, and lines of income and cost that are planned, invoiced or paid. It is a record, not invoicing. A note or a report can be
filed under Money and then follows that right, not Documents. No agent reads it except the assistant (D5a). The money tables are not on the
live channel. **What a rule cannot do** is hide an amount that somebody typed into a task, a comment, a file or an ordinary note.

### D5a. The assistant answers with the asker's access

Money is read through one function that takes the person being answered and returns what that person may see. It needs a scope of its own,
off until the owner switches it on, and it is used only when somebody asks. A write by the assistant elsewhere that repeats an amount it was
given in the last 24 hours is refused. That catches figures, not words or sums it worked out itself.

### D6. What belongs to no project

Tasks in triage, calendar events without a project and contacts tied to no project: nobody but the owner. A line between two clouds: whoever
sees both. Boards and tags: whoever sees a project in them. Regions: whoever has access to every project.

### D7. The database decides; the interface only follows

Row level security decides every row for whoever is signed in. "Write" is not "everything in the row": a trigger lists the columns a person
may set, and the rest is filled in or refused. From that follows:

- comments and history go in through a function that takes the author from the session;
- a task keeps who made it and whether a colleague wrote its text, and until the owner accepts that text no worker starts on it;
- only the owner assigns a task to an agent, answers its questions, or deletes a task for good; other people move it to the bin;
- a task that an agent holds is read-only for everybody else, comments included: a worker would read a comment as an instruction;
- a project lead changes a project's texts and phase, not its slug, its status or its place on the canvas.

Server code reads and writes in the person's own session first, and uses the service role only for what a session cannot do, on ids that
first step returned.

### D8. Where it could leak

The live channel applies the same policies per event; a deletion reaches every subscriber, with ids only. A file is signed only after its row was
read in the person's session, and a signed link works for up to an hour. The assistant, mail, keys, mandates, share links, delegating to an
agent and "Stop everything" stay the owner's. A unique name or address tells whoever writes it that it is taken. What agents read marks a
task whose words are a colleague's (`colleague_text`); a project's context and goals, which a lead may edit, carry no mark.

### D9. Signing in

The owner enters a name and an e-mail address, and the server makes the account. Sign-up stays closed. The person signs in with a code by
e-mail, and the page answers the same for a known and an unknown address. Codes, pauses and limits are per address.

### D10. When somebody leaves

Ending access never deletes the person. The profile is closed, so every rule returns nothing from the next query on, also in an open session;
grants and departments go; the owner picks who takes the open tasks. When the same address is entered again, the owner is asked whether it is
the same person. The same person gets the account back. Somebody else gets one of their own: the earlier account gives the address up, stays
blocked and keeps its name on what it wrote.

### D11. Who did what

What a person does is stored as `person:<profile id>`; the owner's actions stay `admin`. Each person has one `human` agent tied to their
profile, so tasks are assigned as before.

### D12. What this does not protect against

The owner reads everything, and so does whoever runs the server. A colleague can copy what they may see. Text written by a colleague is read
by the owner's agents and can mislead them. There is no second factor, so a person's mailbox is their key.
[SECURITY.md](../../SECURITY.md#with-other-people-in-the-app) has the list.

### D13. An install with one owner

Only additive migrations, no new setting, nothing to set up. The People page and the Money part of a project are there; the rest appears with
the first person.

### D14. How it is proved

One file holds the expected matrix of who reads and writes which table (`supabase/tests/160-access-matrix.test.sql`). The database is tested
against it, and so is the demo's store, which has no row rules of its own and repeats them in code. A test fails when a table has no decision.
Browser tests sign two people in at once on the real sign-in, file store and live channel.

### D15. What the first real test and the review changed

Row estimates gave back pieces of hidden texts, so no column keeps planner samples any more. A file is stored and served by what it is, not by
what its link says. A task with a colleague's words is not handed to a worker by any door. Sign-in limits are counted so that one network
cannot use them up for everybody.

## Consequences

- Every new table and every new column needs a decision, or a test fails.
- The demo's store repeats the rules. The shared matrix is what keeps the two equal.

## Left for later

A mailbox, a calendar and an assistant for each person; leads who answer agents and delegate; keys made by others; a lead who changes the
cover; files under Money; a second factor.
