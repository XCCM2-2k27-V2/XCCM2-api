<?php
/**
 * Formulaire de configuration de l'activité XCCM2 (vu par l'enseignant).
 *
 * Module 9 : le projet se choisit dans la liste des projets XCCM2 de l'enseignant
 * (ou un nouveau nom), et l'enseignant fixe l'accès des étudiants en mode collaboratif.
 */

defined('MOODLE_INTERNAL') || die();
require_once($CFG->dirroot . '/course/moodleform_mod.php');
require_once($CFG->dirroot . '/mod/xccm/lib.php');

class mod_xccm_mod_form extends moodleform_mod {

    /** @var string[] noms des projets XCCM2 existants de l'enseignant */
    protected $existingprojects = null;

    protected function get_existing_projects() {
        global $USER;
        if ($this->existingprojects === null) {
            $baseurl   = get_config('mod_xccm', 'base_url');
            $apisecret = get_config('mod_xccm', 'api_secret');
            $this->existingprojects = ($baseurl && $apisecret)
                ? xccm_list_teacher_projects($baseurl, $apisecret, $USER->email)
                : [];
        }
        return $this->existingprojects;
    }

    // Signatures sans types : doivent rester compatibles avec moodleform_mod (Moodle 5 / PHP 8).
    function definition() {
        $mform = $this->_form;

        $mform->addElement('header', 'general', get_string('general', 'form'));

        $mform->addElement('text', 'name', get_string('name'), ['size' => 64]);
        $mform->setType('name', PARAM_TEXT);
        $mform->addRule('name', null, 'required', null, 'client');

        $this->standard_intro_elements();

        $mform->addElement('header', 'xccm_settings', get_string('pluginadministration', 'mod_xccm'));

        // ── Projet : liste des projets existants ou nouveau nom ──
        $choices = ['__new__' => get_string('project_new', 'mod_xccm')];
        foreach ($this->get_existing_projects() as $projectname) {
            $choices[$projectname] = $projectname;
        }
        $mform->addElement('select', 'project_choice', get_string('project_choice', 'mod_xccm'), $choices);
        $mform->addHelpButton('project_choice', 'project_choice', 'mod_xccm');
        $mform->setDefault('project_choice', '__new__');

        $mform->addElement('text', 'project_name', get_string('project_name', 'mod_xccm'), ['size' => 64]);
        $mform->setType('project_name', PARAM_TEXT);
        $mform->addHelpButton('project_name', 'project_name', 'mod_xccm');
        $mform->hideIf('project_name', 'project_choice', 'neq', '__new__');

        // Module 9 : collaboratif par défaut (un projet partagé par l'enseignant et la classe)
        $modes = [
            'collaborative' => get_string('mode_collaborative', 'mod_xccm'),
            'individual'    => get_string('mode_individual', 'mod_xccm'),
        ];
        $mform->addElement('select', 'mode', get_string('mode', 'mod_xccm'), $modes);
        $mform->setDefault('mode', 'collaborative');

        // ── Accès des étudiants au projet partagé ──
        $access = [
            'viewer'      => get_string('student_access_viewer', 'mod_xccm'),
            'commentator' => get_string('student_access_commentator', 'mod_xccm'),
            'editor'      => get_string('student_access_editor', 'mod_xccm'),
        ];
        $mform->addElement('select', 'student_access', get_string('student_access', 'mod_xccm'), $access);
        $mform->addHelpButton('student_access', 'student_access', 'mod_xccm');
        $mform->setDefault('student_access', 'viewer');
        $mform->hideIf('student_access', 'mode', 'eq', 'individual');

        $mform->addElement('text', 'editor_height', get_string('editor_height', 'mod_xccm'), ['size' => 6]);
        $mform->setType('editor_height', PARAM_INT);
        $mform->setDefault('editor_height', 900);

        $this->standard_coursemodule_elements();
        $this->add_action_buttons();
    }

    /**
     * À l'édition : présélectionne le projet existant dans la liste.
     */
    function data_preprocessing(&$defaultvalues) {
        if (!empty($defaultvalues['project_name'])) {
            $defaultvalues['project_choice'] = in_array($defaultvalues['project_name'], $this->get_existing_projects(), true)
                ? $defaultvalues['project_name']
                : '__new__';
        }
    }

    function validation($data, $files) {
        $errors = parent::validation($data, $files);

        $choice = $data['project_choice'] ?? '__new__';
        if ($choice === '__new__' && trim((string) ($data['project_name'] ?? '')) === '') {
            $errors['project_name'] = get_string('required');
        }
        if (!isset($data['editor_height']) || !is_numeric($data['editor_height']) || (int) $data['editor_height'] < 600) {
            $errors['editor_height'] = get_string('required');
        }
        if (!in_array($data['student_access'] ?? 'viewer', ['viewer', 'commentator', 'editor'], true)) {
            $errors['student_access'] = get_string('required');
        }

        return $errors;
    }
}
