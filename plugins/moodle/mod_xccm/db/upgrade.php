<?php
/**
 * Mises à jour du schéma de l'activité XCCM2.
 */

defined('MOODLE_INTERNAL') || die();

function xmldb_xccm_upgrade($oldversion) {
    global $DB;
    $dbman = $DB->get_manager();

    if ($oldversion < 2026121000) {
        $table = new xmldb_table('xccm');

        // Module 9 : accès des étudiants au projet partagé (lecteur / commentateur / éditeur)
        $field = new xmldb_field('student_access', XMLDB_TYPE_CHAR, '20', null, XMLDB_NOTNULL, null, 'viewer', 'editor_height');
        if (!$dbman->field_exists($table, $field)) {
            $dbman->add_field($table, $field);
        }

        // Module 9 : enseignant propriétaire du projet partagé
        $field = new xmldb_field('owner_email', XMLDB_TYPE_CHAR, '255', null, null, null, '', 'student_access');
        if (!$dbman->field_exists($table, $field)) {
            $dbman->add_field($table, $field);
        }

        upgrade_mod_savepoint(true, 2026121000, 'xccm');
    }

    if ($oldversion < 2026121600) {
        // Module 9 : les nouvelles activités sont collaboratives par défaut
        $table = new xmldb_table('xccm');
        $field = new xmldb_field('mode', XMLDB_TYPE_CHAR, '20', null, XMLDB_NOTNULL, null, 'collaborative', 'project_name');
        $dbman->change_field_default($table, $field);

        upgrade_mod_savepoint(true, 2026121600, 'xccm');
    }

    return true;
}
