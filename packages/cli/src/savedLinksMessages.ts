export const describeDamagedSavedLinks = (path: string): string =>
    `The file ${path} is damaged, so BurnPass can't read your saved links.`;
export const describeUnreadableSavedLinks = (path: string): string =>
    `Can't read ${path}. Check the permissions of the file and its folder, then try again.`;
export const describeUnwritableSavedLinks = (path: string): string =>
    `Can't write to ${path}. Check the permissions of the file and its folder, then try again.`;
export const describeDiskFullForSavedLinks = (path: string): string =>
    `Can't write to ${path} because the disk is full.`;
export const describeBusySavedLinks = (path: string): string =>
    `Can't write to ${path} because another BurnPass command is using it. Try again.`;
