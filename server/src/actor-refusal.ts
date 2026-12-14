/**
 * Who is asking was refused. The status is the one `requireUser` answers the rest of the API with:
 * 401 when nobody is signed in (no session, an app token that is not valid, a Recorder bearer that
 * resolves to nobody), and 403 when a signed-in person has no workspace role.
 *
 * The runtime answers a refusal before it reads anything (#480). Any other failure a resolver throws
 * is not a refusal, and stays a 500.
 */
export class ActorRefusal extends Error {
  readonly status: 401 | 403;

  constructor(status: 401 | 403, message: string) {
    super(message);
    this.name = "ActorRefusal";
    this.status = status;
  }
}
