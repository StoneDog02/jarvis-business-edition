// The workspaces Jarvis starts with. This is the one place to edit before giving a copy to
// someone else. New entries added here appear on the next start; ids name the folders on disk,
// so don't change one that is already in use (its data would be left behind).
//
// kind: 'personal' has no business pages (About, Website, Quotes). 'business' has them.

export const WORKSPACE_SEED = Object.freeze([
  { id: 'personal', name: 'Personal', kind: 'personal', projects: [] },
  { id: 'bodyiq', name: 'BODYiQ', kind: 'business', projects: [] },
  {
    id: 'freelance', name: 'Freelance', kind: 'business',
    projects: [
      { id: 'takeoffs', name: 'Takeoffs' },
      { id: 'kava-training', name: 'Kava Training' },
      { id: 'complete-trainer', name: 'Complete Trainer' },
      { id: 'other-clients', name: 'Other Clients' },
    ],
  },
]);
