-- Kept from the old Supabase database.
-- Makes a notification for each assigned student when an assignment changes.
CREATE OR REPLACE FUNCTION notify_students_of_assignment()
RETURNS TRIGGER AS $$
BEGIN
  INSERT INTO notifications (user_id, title, message, type, metadata)
  SELECT DISTINCT
    sa.student_id,
    CASE
      WHEN TG_OP = 'INSERT' THEN 'New Assignment: ' || NEW.title
      ELSE 'Assignment Updated: ' || NEW.title
    END,
    CASE
      WHEN TG_OP = 'INSERT' THEN 'You have a new assignment due on ' || NEW.due_date::text
      ELSE 'An assignment has been updated. Check the details.'
    END,
    'info',
    jsonb_build_object('assignment_id', NEW.id, 'action', CASE WHEN TG_OP = 'INSERT' THEN 'created' ELSE 'updated' END)
  FROM student_assignments sa
  WHERE sa.assignment_id = NEW.id;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
DROP TRIGGER IF EXISTS trigger_notify_assignment_created ON assignments;
--> statement-breakpoint
CREATE TRIGGER trigger_notify_assignment_created
  AFTER INSERT ON assignments
  FOR EACH ROW EXECUTE FUNCTION notify_students_of_assignment();
--> statement-breakpoint
DROP TRIGGER IF EXISTS trigger_notify_assignment_updated ON assignments;
--> statement-breakpoint
CREATE TRIGGER trigger_notify_assignment_updated
  AFTER UPDATE ON assignments
  FOR EACH ROW EXECUTE FUNCTION notify_students_of_assignment();
