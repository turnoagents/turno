import { createFileRoute } from "@tanstack/react-router";
import { BotSubpage } from "@/components/bot-profile/bot-subpage";
import { NewRoutineButton } from "@/components/routines/new-routine-button";
import {
  RoutinesBulkButton,
  RoutinesBulkProvider,
} from "@/components/routines/routines-bulk";
import { RoutinesList } from "@/components/routines/routines-list";

export const Route = createFileRoute("/_authed/_app/bots/$agentId/routines")({
  component: RouteComponent,
});

function RouteComponent() {
  const { agentId } = Route.useParams();
  return <RoutinesPage agentId={agentId} />;
}

export function RoutinesPage({ agentId }: { agentId: string }) {
  return (
    <RoutinesBulkProvider agentId={agentId}>
      <BotSubpage
        action={
          <>
            <RoutinesBulkButton />
            <NewRoutineButton agentId={agentId} />
          </>
        }
        agentId={agentId}
        description="Manage this agent’s scheduled routines. Turn a routine off, run it now, or delete it."
        title="Routines"
      >
        {(agent) => <RoutinesList agentId={agent.id} />}
      </BotSubpage>
    </RoutinesBulkProvider>
  );
}
