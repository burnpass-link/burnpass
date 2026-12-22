export interface AudienceMessage {
    cli: string;
    mcp: string;
}

export class CommandError extends Error {
    constructor(
        message: string,
        readonly messageForMcp: string = message,
    ) {
        super(message);
    }
}

export const createCommandError = (message: string | AudienceMessage): CommandError => {
    return typeof message === 'string' ? new CommandError(message) : new CommandError(message.cli, message.mcp);
};
