interface AccountData {
	steamId: string;
	accountName: string;
	personaName: string;
	mostRecent: boolean;
}

interface AuthEvent {
	event: string;
	data: unknown;
}

interface AuthScan extends AuthEvent {
	event: "guardScan";
	data: {
		challengeUrl: string;
	};
}

interface NeedsCode extends AuthEvent {
	event: "needsCode";
	data: {
		allowedKinds: number[];
	};
}

interface AuthApproved extends AuthEvent {
	event: "approved";
	data: {
		accountName: string;
	};
}

interface AuthExpired extends AuthEvent {
	event: "expired";
	data: unknown;
}

interface AuthError extends AuthEvent {
	event: "error";
	data: {
		error: string;
	};
}

type AuthState = AuthScan | NeedsCode | AuthApproved | AuthExpired | AuthError;

export type {
	AccountData,
	AuthApproved,
	AuthError,
	AuthExpired,
	AuthScan,
	AuthState,
	NeedsCode,
};
