# Project memory

Every project has a memory that all of its threads share. Agents read it before they start work and save to it what a later thread would otherwise have to ask you again: your preferences, decisions you made, and setup details that are not in the repository.

Memory works with every provider, because agents reach it through TREYAM's own tools.

## How it is organized

Memory is a small set of Markdown documents, one per subject. `/MEMORY.md` is the index: one line per document, pointing to it. A document starts with a short `name` and `description`, and stays under 4 KB; a larger subject is split into narrower documents.

## Ask an agent to remember or forget

Say it in plain words, such as "remember that we deploy on Fridays" or "forget the old staging URL". The agent saves, updates, or deletes the document and its line in the index. Work you want kept only for the current thread does not belong in memory.

## Things to know

- Memory belongs to one project on one environment. Threads in other projects do not see it.
- When two threads change the same document at once, the second change is refused and that agent reads the document again before it retries, so neither change is lost silently.
- Memory is stored in your TREYAM home, under `userdata/project-memory`. Deleting a project does not delete its memory folder.
