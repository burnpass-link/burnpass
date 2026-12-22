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

export const createCommandError = ({ cli, mcp }: AudienceMessage): CommandError => new CommandError(cli, mcp);
