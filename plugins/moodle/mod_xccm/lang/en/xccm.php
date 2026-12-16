<?php
$string['modulename']       = 'XCCM2 Content Editor';
$string['modulenameplural'] = 'XCCM2 Content Editors';
$string['pluginname']       = 'XCCM2 Content Editor';

$string['xccm:addinstance'] = 'Add a new XCCM2 activity';
$string['xccm:view']        = 'View XCCM2 activity';

$string['project_name']        = 'Project name';
$string['project_name_help']   = 'Name of the XCCM2 project to open. In individual mode, use {user_id} as a placeholder to create a separate project per student (e.g. "report_{user_id}").';
$string['mode']                = 'Collaboration mode';
$string['mode_individual']     = 'Individual (one project per student)';
$string['mode_collaborative']  = 'Collaborative (shared project)';
$string['editor_height']       = 'Editor height (px)';

$string['pluginadministration'] = 'XCCM2 administration';
$string['xccm_base_url']        = 'XCCM2 base URL';
$string['xccm_base_url_desc']   = 'Public URL of the XCCM2 frontend (embed + proxied API), e.g. https://xccm-2.vercel.app';
$string['xccm_base_url_rewrite_hint'] = 'The frontend must proxy /api/* to the XCCM2 API (Next.js rewrites).';
$string['nonewmodules']         = 'No XCCM2 activities in this course';
$string['xccm_api_secret']      = 'API secret';
$string['xccm_api_secret_desc'] = 'Secret of this Moodle site in XCCM2: its entry in PLUGIN_SITE_SECRETS (recommended, one secret per site) or PLUGIN_API_SECRET in the XCCM2 .env.';

$string['error_no_baseurl']  = 'XCCM2 base URL is not configured. Contact your administrator.';
$string['error_no_secret']   = 'XCCM2 API secret is not configured. Contact your administrator.';
$string['error_auth_failed'] = 'Could not authenticate with XCCM2. Please try again or contact your administrator.';
$string['error_no_project']  = 'No project name is configured for this activity.';
$string['error_export_failed'] = 'Could not generate the course file. Make sure the project has content, then try again.';
$string['error_store_failed']  = 'The file was generated but could not be stored in Moodle.';

$string['exports_title']   = 'Copies saved in Moodle';
$string['exports_intro']   = 'Save a PDF copy of your course here so you can find and download it from Moodle, even outside the editor.';
$string['exports_empty']   = 'No saved copies yet.';
$string['save_to_moodle']  = 'Save a copy in Moodle (PDF)';
$string['export_saving']   = 'Generating and saving…';
$string['export_saved']    = 'Copy saved in Moodle. You can download it below.';

// ── Module 9 ──
$string['xccm:edit']                    = 'Open the XCCM2 editor (teacher)';
$string['project_choice']               = 'XCCM2 project';
$string['project_choice_help']          = 'Pick one of your existing XCCM2 projects, or "New project" to type a name (the project is created on first launch).';
$string['project_new']                  = '— New project —';
$string['student_access']               = 'Student access (collaborative mode)';
$string['student_access_help']          = 'Reader: students read the course and do the exercises. Commenter: they can also comment. Editor: they edit the course with the teacher.';
$string['student_access_viewer']        = 'Reader (read and exercises)';
$string['student_access_commentator']   = 'Commenter (read and comment)';
$string['student_access_editor']        = 'Editor (edit the course)';
$string['link_account']        = 'Link my XCCM2 account';
$string['link_account_help']   = 'Once the account is linked, come back to this page and refresh it.';
