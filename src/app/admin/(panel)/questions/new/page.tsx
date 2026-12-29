import { PageHeader } from "@/components/admin/ui";
import { QuestionForm } from "@/components/admin/QuestionForm";

export default function NewQuestion() {
  return (
    <div className="space-y-4">
      <PageHeader title="Add a question" back={{ href: "/admin/questions", label: "Question bank" }}>
        Manual questions follow the same rules as generated ones: a source, a verbatim supporting excerpt that includes the number, and approval
        before they can be scheduled. New questions go to the review queue.
      </PageHeader>
      <QuestionForm />
    </div>
  );
}
