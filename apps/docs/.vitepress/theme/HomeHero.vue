<script setup lang="ts">
import Shot from './Shot.vue';
</script>

<template>
  <section class="tl-hero">
    <div class="tl-hero-glow" aria-hidden="true" />
    <div class="tl-hero-inner">
      <a class="tl-pill" href="/assistant">
        <span class="tl-pill-tag">New</span>
        <span class="tl-pill-text">The Assistant drafts workflows from plain language</span>
        <span class="tl-pill-arrow">→</span>
      </a>
      <h1 class="tl-hero-title">Automate the work.<br />Keep the control.</h1>
      <p class="tl-hero-lead">
        Tipeline runs browser, file, AI, SSH, email, OCR and database steps from one YAML file.
        Build it in the Desktop app, then run it from the CLI, a schedule, an app or your team's
        server.
      </p>
      <div class="tl-hero-actions">
        <a class="tl-btn tl-btn-primary" href="/guide/introduction">Get started</a>
        <a class="tl-btn tl-btn-ghost" href="/actions">Browse actions <span>→</span></a>
      </div>
    </div>

    <div class="tl-mock-wrap">
      <Shot
        class="tl-hero-shot"
        name="workflow-builder"
        alt="The Tipeline workflow builder: a workflow's steps in order, the action library on the left and its variables on the right"
        eager
      />
    </div>
  </section>
</template>
