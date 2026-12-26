# ADR-0029: live voice calls with the assistant

Status: accepted, December 2026. Data: docs/01 §9.24. Contract: docs/02 §11. Optional: without `GEMINI_VOICE_API_KEY` there are no calls.

## Context

Voice notes are slow. A live model with interruption feels like a call, but speech recognition mishears, and a misheard sentence must not approve something
or start an agent.

## Decision

### D1. In the app, owner only

The same checks as the chat page. No phone number.

### D2. The browser holds the audio, the server holds everything else

The browser connects to Google with a one-use token that the server made. The model, instructions and tools are locked into it. When the
model calls a tool, the browser passes the call to the server, which checks it, runs it and answers. No key reaches the browser except that token.

### D3. One more host

`connect-src` gains the address of Google's live API, nothing else.

### D4. The gate

Reading needs no confirmation. Every write, decision and hand-off does, in three layers:

1. **The server** answers the first request with a sentence to read aloud and a one-use code, valid for 60 seconds and bound to the exact arguments.
2. **The app's own code**, not the model, decides what counts as yes: the whole turn must be one of a few fixed phrases, and any negative word makes it a
   no. The first use of a code spends it.
3. **The model** is told to wait.

Decisions also need a tap on "Confirm", unless you turn that off with `ATLAS_CALL_DECISIONS_REQUIRE_TAP=false`. They are recorded as the owner's, with `voice` as the way.

Mail and free questions go to the assistant as hand-offs that the server owns, so hanging up does not lose them. **Never by voice:** sending mail, deleting
anything, keys, mandates and settings.

### D5. One memory

The transcript, the tool calls and a summary are stored, and the summary is sent to the assistant's chat.

### D6. Limits where the cost starts

Minutes per call and per day, and euros per month. The server refuses a new call past them. A lost call is closed and billed at its upper limit.

### D7. Voice and language

Set on the server, from the instance's language.

## Amendments

### A1. Answers before the build

1. **Mail is never stored in a transcript.** A marker replaces it, and the database refuses anything else.
2. "Stop everything" ends open calls and hand-offs.
3. Logging conversations and follow-ups are gated writes.
4. The owner, and nobody else, can delete a call. The cost stays in the ledger.
5. When a tap is required, the tap alone decides.
6. A word that might be a no counts as a no. A false no costs one more "yes".

### A2. What the first real calls taught

The whole setup is locked in the token. Cost grows with the length of the context, so the call restarts from a text history about once a minute, in a
quiet moment.

### A3. What the reviews changed

One open confirmation per call. The yes must come after the sentence was heard, and what was heard must match what was asked. A shell command is
confirmed by voice only when it is short and plain, otherwise on the screen. An ended call is billed at the higher of its reported use and its
length.

### A4. A call in the instance's language, and a stricter gate

- The call speaks the instance's language. What it matches (yes, no, numbers, times) is one module per language, `src/lib/voice/lang/`. A yes in another
  language is not a yes. In English the word "confirm" alone is not one either, because the assistant's own question ends with it.
- What was heard must **end** with the sentence that was asked, so a yes to a later question confirms nothing.
- The tap on "Confirm" is on unless you turn it off.
- Delegating without instructions reads back the text that the worker will get. If it is too long to say, the call refuses.
- A command that comes up while the assistant reads mail is denied at once, and never offered to the call.
- The chat offers only "Deny" when it cannot show a command whole and as it is.

## Accepted risks

- Speech recognition can turn a no into a yes. The gate lowers that risk; it cannot remove it.
- The confirmation compares texts that the browser sends. A person who controls the owner's browser is already the owner.
- The assistant's answer to a free question can quote a mail, and then stands in the transcript.
- The monthly limit is enforced by the app. Set a budget at the provider as well.

## Amendment: the read-back check (Dec 2026)

`readback_heard` allows 4,000 characters, and a new field `readback_cut` says that the browser had to shorten it: a shortened text never
counts as heard. Before the read-back only a short opener and at most three other words are accepted, and never a question.
