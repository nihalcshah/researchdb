-- Seeds fictional identities, qualifications, and openings for the demo and local tests.
-- Load once after the baseline schema into an empty database.
BEGIN;
INSERT INTO researchdb.student VALUES
 ('demo-alex','Alex Demo','alex@example.invalid','Junior',15,'Fictional Python coursework'),
 ('demo-blair','Blair Demo','blair@example.invalid','Sophomore',8,NULL),
 ('demo-casey','Casey Demo','casey@example.invalid','Senior',20,'Fictional SQL project');
INSERT INTO researchdb.professor VALUES
 ('demo-prof-1','Dr. Morgan Demo','morgan@example.invalid','recruiting',NULL,'Fictional research program','Computer Science');
INSERT INTO researchdb.research_area VALUES ('AI','Fictional AI demonstration'),('Data Systems','Fictional data systems demonstration');
INSERT INTO researchdb.skill VALUES ('Python','Programming'),('SQL','Programming');
INSERT INTO researchdb.course VALUES ('CS 3114','Data Structures',3),('CS 4604','Database Management',3);
INSERT INTO researchdb.research_lab(name,description,location,department_name)
 VALUES ('Demo Research Lab','Entirely fictional','Demo building','Computer Science');
INSERT INTO researchdb.research_project(project_title,description,start_date,project_status,lab_id)
 SELECT 'Demo Qualification Matching','Fictional project',DATE '2026-09-01','active',lab_id FROM researchdb.research_lab WHERE name='Demo Research Lab';
INSERT INTO researchdb.research_opening(opening_title,description,opening_status,work_mode,no_of_positions,hours_per_week,application_deadline,project_id)
 SELECT 'Demo Python Research Assistant','Fictional position','open','Hybrid',2,10,DATE '2027-12-01',project_id FROM researchdb.research_project WHERE project_title='Demo Qualification Matching';
INSERT INTO researchdb.research_opening(opening_title,description,opening_status,work_mode,no_of_positions,hours_per_week,application_deadline,project_id)
 SELECT 'Demo SQL Research Assistant','Fictional position','open','Remote',1,8,DATE '2027-12-01',project_id FROM researchdb.research_project WHERE project_title='Demo Qualification Matching';
-- Include students with different skill and course coverage so the scores vary.
INSERT INTO researchdb.student_major VALUES ('demo-alex','Computer Science'),('demo-blair','Computer Science'),('demo-casey','Computer Science');
INSERT INTO researchdb.student_minor VALUES ('demo-alex','Mathematics');
INSERT INTO researchdb.student_interest VALUES ('demo-alex','AI',5),('demo-blair','AI',3),('demo-casey','Data Systems',5);
INSERT INTO researchdb.student_skill VALUES ('demo-alex','Python',2,4),('demo-alex','SQL',1,3),('demo-blair','Python',0.5,2),('demo-casey','Python',1,3),('demo-casey','SQL',3,5);
INSERT INTO researchdb.courses_completed VALUES ('demo-alex','CS 3114','Fall 2025','A'),('demo-blair','CS 3114','Spring 2026','B'),('demo-casey','CS 3114','Fall 2024','A'),('demo-casey','CS 4604','Spring 2026','A');
INSERT INTO researchdb.professor_specialization VALUES ('demo-prof-1','AI');
INSERT INTO researchdb.lab_manager SELECT 'demo-prof-1',lab_id FROM researchdb.research_lab;
INSERT INTO researchdb.project_lead SELECT 'demo-prof-1',project_id FROM researchdb.research_project;
INSERT INTO researchdb.project_research_area SELECT project_id,'AI' FROM researchdb.research_project;
-- Link criteria through the generated opening IDs using the fictional titles.
INSERT INTO researchdb.required_skill SELECT opening_id,'Python','Required',3 FROM researchdb.research_opening WHERE opening_title='Demo Python Research Assistant';
INSERT INTO researchdb.required_skill SELECT opening_id,'SQL','Preferred',3 FROM researchdb.research_opening WHERE opening_title='Demo Python Research Assistant';
INSERT INTO researchdb.required_skill SELECT opening_id,'SQL','Required',4 FROM researchdb.research_opening WHERE opening_title='Demo SQL Research Assistant';
INSERT INTO researchdb.required_course SELECT opening_id,'CS 3114','Required' FROM researchdb.research_opening WHERE opening_title='Demo Python Research Assistant';
INSERT INTO researchdb.required_course SELECT opening_id,'CS 4604','Preferred' FROM researchdb.research_opening WHERE opening_title='Demo SQL Research Assistant';
INSERT INTO researchdb.application(statement_of_interest,student_pid,opening_id)
 SELECT 'Fictional application for demonstration only','demo-alex',opening_id FROM researchdb.research_opening WHERE opening_title='Demo Python Research Assistant';
COMMIT;
