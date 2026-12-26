---
name: deslop-ui
description: Strip AI slop from a screen, or build one without it
argument-hint: "[screen, file, URL or request]"
disable-model-invocation: true
---

# Deslop UI

Slop looks finished and helps nobody. The test, for every element: what could
the user no longer do or decide without it? If the answer is nothing, it is slop.

The project's design system wins over this file. Reuse its components before you
draw your own.

## Four reflexes

Slop comes from four reflexes. Look for each one in the screen and in your own work.

**Filling.** An empty area feels unfinished, so a metric, a card or a subtitle
lands in it. Leave it empty. A number stays if someone acts on it, a status if it
differs from the normal one, a section if it applies to this user. A made-up
figure is a lie, even as a placeholder.

**Decorating.** Nothing stands out, so color, boxes and icons pile up. Pick the
one thing the screen is for and let size, weight and position carry it. Group
with space, each control beside what it affects. A line, a box or a color comes
last and has to mean something. The giveaways: gradients and glows, a stripe down
the side of a card, boxes inside boxes, sparkles, emoji as icons, tiny capitals
above a heading, numbers on things that have no order, filled buttons competing.

**Narrating.** The screen explains itself instead of being clear. Rename or
rearrange before you add a sentence. Speak the user's words, the same word for
the same thing everywhere, and let a button say what the click does. What people
need to get it right, such as an expected format or an effect they can't undo,
is in view before they act. The rest goes.

**Stopping at the happy path.** The mockup state works and the others are left to
chance. Play them: loading, empty, failed, one item, a thousand, a very long
name, a phone, the keyboard, a refresh. The page keeps its shape while it loads.
An empty view says what will be there and how to start, a failed one what to do
next. A refresh or a shared link comes back to the same tab and filters.

## How far to go

- **You are building or changing a screen**: hold your own work to this and leave
  the rest as it is. Name the slop you saw around it in your reply.
- **You are asked to clean one up**: take the whole screen. Fix style, copy and
  layout. Whatever shows data or does something, list with your recommendation
  and wait for a yes. Delete the code that served only what you removed.

## Finish on the screen

Open it rendered, at laptop and phone widths, and run the test again on what you
see rather than on the code. If you can't render it, say so.
